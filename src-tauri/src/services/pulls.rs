//! The pull requests of a branch, their checks and what can be done to them.
//! `PullRequestProvider` is the strategy interface; the app injects one implementation at
//! startup (`GithubPullRequests`). Plain Rust, no Tauri types.

use std::path::Path;
use std::sync::Arc;
use std::thread;

use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::models::{
    ChecksState, Conversation, Label, MergeMethod, MergeState, Mergeability, NewPullRequest,
    PipelineGroup, PipelineRun, PullAction, PullCommit, PullEdit, PullField, PullRequest, PullRequestDetails,
    PullRequestOptions, PullRequestPlan, ReviewState, Reviewer, RunAction,
};
use crate::services::conversation::{self, MAX_BODY};
use crate::services::github_api::{self, get as github_get, graphql, send, Verb};
use crate::services::{git, github, pipeline, remote};

/// Most pull requests the overview lists for one branch.
const MAX_LISTED: usize = 5;
/// GitHub's biggest page, and most of them read of one list.
const PAGE_SIZE: usize = 100;
const MAX_PAGES: usize = 10;
/// GitHub's own limits, in characters.
const MAX_TITLE: usize = 256;
const MAX_NAME: usize = 100;

pub trait PullRequestProvider: Send + Sync {
    /// The pull requests opened from `branch` of the repo at `root`, newest first. Empty when
    /// the repo has no matching remote or the provider can't see it (private, offline).
    fn for_branch(&self, root: &Path, branch: &str) -> AppResult<Vec<PullRequest>>;
    /// The merged pull request that has everything on the checked-out `branch`. `None` when the
    /// branch has newer commits or a pull request still open.
    fn merged(&self, root: &Path, branch: &str) -> AppResult<Option<u64>>;
    /// Pull request `number` on its own, whatever branch is checked out.
    fn details(&self, root: &Path, number: u64) -> AppResult<PullRequestDetails>;
    /// Its commits, oldest first. GitHub lists 250 at most.
    fn commits(&self, root: &Path, number: u64) -> AppResult<Vec<PullCommit>>;
    /// What the fields of the repo's pull requests can be set to.
    fn options(&self, root: &Path) -> AppResult<PullRequestOptions>;
    /// Changes its title, description or base.
    fn edit(&self, root: &Path, number: u64, edit: PullEdit) -> AppResult<()>;
    /// Adds `name` to one of its lists, or takes it off.
    fn set_field(
        &self,
        root: &Path,
        number: u64,
        field: PullField,
        name: &str,
        on: bool,
    ) -> AppResult<()>;
    /// Everything written on it.
    fn conversation(&self, root: &Path, number: u64) -> AppResult<Conversation>;
    /// Writes on it: a reply in `thread`, else a comment of its own. Returns what the user has
    /// to know when nobody else can read it yet.
    fn comment(
        &self,
        root: &Path,
        number: u64,
        body: &str,
        thread: Option<&str>,
    ) -> AppResult<Option<String>>;
    /// Marks a thread of pull request `number` as resolved, or as open again.
    fn resolve(&self, root: &Path, number: u64, thread: &str, resolved: bool) -> AppResult<()>;
    /// Changes the state of pull request `number`.
    fn act(&self, root: &Path, number: u64, action: PullAction) -> AppResult<()>;
    /// Merges pull request `number`, unless its last commit is no longer `sha`.
    fn merge(&self, root: &Path, number: u64, method: MergeMethod, sha: &str) -> AppResult<()>;
    /// What ran for each commit of pull request `number`, newest first.
    fn pipelines(&self, root: &Path, number: u64) -> AppResult<Vec<PipelineRun>>;
    /// The checks of commit `sha` of pull request `number`, with the steps of their jobs.
    fn pipeline(&self, root: &Path, number: u64, sha: &str) -> AppResult<Vec<PipelineGroup>>;
    /// Runs a workflow run or its jobs again, or stops it.
    fn act_on_run(&self, root: &Path, action: RunAction) -> AppResult<()>;
    /// What a pull request from the checked-out `branch` would start from, or why there can't
    /// be one. It only reads this machine.
    fn plan(&self, root: &Path, branch: &str) -> AppResult<PullRequestPlan>;
    /// Opens a pull request from `branch`, which `origin` already has. Returns what couldn't be
    /// set once it was open.
    fn create(&self, root: &Path, branch: &str, pull: &NewPullRequest)
        -> AppResult<Option<String>>;
}

/// Opens a pull request from `branch`, pushing it first when `origin` is behind. Nothing is
/// pushed unless the request is valid and can be made. Returns what couldn't be set.
pub fn open(
    provider: &dyn PullRequestProvider,
    root: &Path,
    branch: &str,
    pull: NewPullRequest,
) -> AppResult<Option<String>> {
    let pull = validate_new_pull(branch, pull)?;
    git::validate_branch_name(root, &pull.base)?;
    let plan = provider.plan(root, branch)?;
    if let Some(blocker) = plan.blocker {
        return Err(AppError::InvalidInput(blocker));
    }
    if plan.needs_push {
        git::publish(root, branch)?;
    }
    provider.create(root, branch, &pull)
}

fn validate_new_pull(head: &str, pull: NewPullRequest) -> AppResult<NewPullRequest> {
    let base = check_base(&pull.base)?;
    if base == head {
        return Err(AppError::InvalidInput(
            "The base must be another branch".into(),
        ));
    }
    for (field, names) in lists(&pull) {
        names.iter().try_for_each(|name| check_name(field, name))?;
    }
    Ok(NewPullRequest {
        title: check_title(&pull.title)?,
        body: check_description(&pull.body)?,
        base,
        ..pull
    })
}

fn check_title(title: &str) -> AppResult<String> {
    let title = title.trim();
    if title.is_empty() {
        Err(AppError::InvalidInput("Write a title".into()))
    } else if title.chars().count() > MAX_TITLE {
        Err(AppError::InvalidInput("The title is too long".into()))
    } else {
        Ok(title.to_string())
    }
}

fn check_description(body: &str) -> AppResult<String> {
    let body = body.trim();
    if body.chars().count() > MAX_BODY {
        Err(AppError::InvalidInput("The description is too long".into()))
    } else {
        Ok(body.to_string())
    }
}

fn check_base(base: &str) -> AppResult<String> {
    let base = base.trim();
    if base.is_empty() {
        Err(AppError::InvalidInput("Choose a base branch".into()))
    } else {
        Ok(base.to_string())
    }
}

/// The lists a new pull request starts with.
fn lists(pull: &NewPullRequest) -> [(PullField, &[String]); 3] {
    [
        (PullField::Reviewer, &pull.reviewers),
        (PullField::Assignee, &pull.assignees),
        (PullField::Label, &pull.labels),
    ]
}

/// A username, or a label's name, which can be about anything.
pub(crate) fn check_name(field: PullField, name: &str) -> AppResult<()> {
    let user = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '[' | ']');
    let fits = !name.is_empty()
        && name.chars().count() <= MAX_NAME
        && match field {
            // A label goes in a URL, where dots alone would name another resource.
            PullField::Label => !matches!(name, "." | "..") && !name.contains(char::is_control),
            PullField::Reviewer | PullField::Assignee => {
                !matches!(name, "." | "..") && name.chars().all(user)
            }
        };
    if fits {
        Ok(())
    } else {
        Err(AppError::InvalidInput("Invalid name".into()))
    }
}

/// The request that adds `names` to a list or takes them off, with its path in the repo.
/// Labels come off one at a time.
fn field_request(number: u64, field: PullField, names: &[String], on: bool) -> (Verb, String, Value) {
    let verb = if on { Verb::Post } else { Verb::Delete };
    match field {
        PullField::Reviewer => (
            verb,
            format!("pulls/{number}/requested_reviewers"),
            json!({ "reviewers": names }),
        ),
        PullField::Assignee => (
            verb,
            format!("issues/{number}/assignees"),
            json!({ "assignees": names }),
        ),
        PullField::Label if on => (
            verb,
            format!("issues/{number}/labels"),
            json!({ "labels": names }),
        ),
        PullField::Label => {
            let name = names.first().map(String::as_str).unwrap_or_default();
            let name = encode_query(name).replace('/', "%2F");
            (verb, format!("issues/{number}/labels/{name}"), json!({}))
        }
    }
}

fn change_field(
    (owner, repo): (&str, &str),
    number: u64,
    field: PullField,
    names: &[String],
    on: bool,
) -> AppResult<()> {
    let (verb, tail, body) = field_request(number, field, names, on);
    let answer = send(verb, &format!("/repos/{owner}/{repo}/{tail}"), &body)?;
    // GitHub drops who can't be assigned without a word.
    if on && field == PullField::Assignee && !assigned(&answer, names) {
        return Err(AppError::Network(
            "GitHub didn't assign everyone. They need access to the repository".into(),
        ));
    }
    Ok(())
}

fn assigned(issue: &Value, names: &[String]) -> bool {
    let known = logins(&issue["assignees"]);
    names
        .iter()
        .all(|name| known.iter().any(|k| k.eq_ignore_ascii_case(name)))
}

pub(crate) fn edit_payload(edit: &PullEdit) -> AppResult<Value> {
    let mut payload = serde_json::Map::new();
    if let Some(title) = &edit.title {
        payload.insert("title".into(), json!(check_title(title)?));
    }
    if let Some(body) = &edit.body {
        payload.insert("body".into(), json!(check_description(body)?));
    }
    if let Some(base) = &edit.base {
        payload.insert("base".into(), json!(check_base(base)?));
    }
    if payload.is_empty() {
        return Err(AppError::InvalidInput("Nothing to change".into()));
    }
    Ok(Value::Object(payload))
}

fn create_payload(head: &str, pull: &NewPullRequest) -> Value {
    json!({
        "title": pull.title,
        "body": pull.body,
        "head": head,
        "base": pull.base,
        "draft": pull.draft,
    })
}

/// The first reason `branch` can't have a pull request, worded for the menu's tooltip.
fn blocker(
    branch: &str,
    facts: &git::BranchFacts,
    on_github: bool,
    connected: bool,
) -> Option<String> {
    let default = facts.default_branch.as_deref();
    if !on_github {
        Some("No GitHub remote".into())
    } else if default == Some(branch) {
        Some("On the default branch".into())
    } else if !connected {
        Some("Connect GitHub in Settings".into())
    } else if facts.commits == Some(0) {
        Some(format!("No commits over {}", default.unwrap_or_default()))
    } else {
        None
    }
}

/// Managed state holding the injected provider.
pub struct Pulls(pub Arc<dyn PullRequestProvider>);

/// Finds pull requests on github.com through the public API, signed in when the user
/// connected GitHub. The repo comes from the `origin` remote.
pub struct GithubPullRequests;

impl PullRequestProvider for GithubPullRequests {
    fn for_branch(&self, root: &Path, branch: &str) -> AppResult<Vec<PullRequest>> {
        let Some((owner, repo)) = github_repo(root) else {
            return Ok(Vec::new());
        };
        let list = github_get(&branch_pulls_path(&owner, &repo, branch))?;
        let items = list.as_array().map(Vec::as_slice).unwrap_or_default();
        // Merging and messages take the token, and each answer is one more request.
        let connected = github_api::signed_in();
        let (owner, repo) = (owner.as_str(), repo.as_str());
        Ok(thread::scope(|scope| {
            let counts = scope.spawn(move || {
                let wanted = connected && !items.is_empty();
                wanted.then(|| conversation::counts(owner, repo, branch).ok())?
            });
            let reads: Vec<_> = items
                .iter()
                .map(|item| {
                    scope.spawn(move || {
                        read_listed(owner, repo, item, connected).map(|pr| mark_newer(root, pr))
                    })
                })
                .collect();
            let counts = counts.join().ok().flatten();
            reads
                .into_iter()
                .filter_map(|read| read.join().ok().flatten())
                .map(|pr| PullRequest {
                    messages: counts.as_ref().and_then(|c| c.get(&pr.number).copied()),
                    ..pr
                })
                .collect()
        }))
    }

    fn merged(&self, root: &Path, branch: &str) -> AppResult<Option<u64>> {
        let (Some((owner, repo)), Some(head)) = (github_repo(root), git::head_sha(root)) else {
            return Ok(None);
        };
        let list = github_get(&branch_pulls_path(&owner, &repo, branch))?;
        let items = list.as_array().map(Vec::as_slice).unwrap_or_default();
        Ok(merged_pull(items, |number, sha| {
            // GitHub can have merged commits this machine never fetched: then its list tells.
            git::head_is_within(root, sha).unwrap_or_else(|| {
                self.commits(root, number)
                    .is_ok_and(|commits| commits.iter().any(|c| c.sha == head))
            })
        }))
    }

    fn details(&self, root: &Path, number: u64) -> AppResult<PullRequestDetails> {
        let (owner, repo) = require_repo(root)?;
        let (owner, repo) = (owner.as_str(), repo.as_str());
        let path = format!("/repos/{owner}/{repo}/pulls/{number}");
        const UNREADABLE: &str = "Can't read that pull request";
        let unreadable = || AppError::Network(UNREADABLE.into());
        let pull = github_get(&path).map_err(|e| e.read_failure(UNREADABLE))?;
        let connected = github_api::signed_in();
        let (reviews, checks, merge) = thread::scope(|scope| {
            let reviews = scope.spawn(|| get_all(&format!("{path}/reviews")));
            let checks = scope.spawn(|| read_checks(owner, repo, &pull));
            let merge = connected
                .then(|| complete_mergeability(owner, repo, &pull))
                .flatten();
            (reviews.join(), checks.join(), merge)
        });
        let reviews = reviews
            .map_err(|_| unreadable())?
            .map_err(|e| e.read_failure(UNREADABLE))?;
        let read = PullRequest {
            checks: checks.ok().flatten(),
            merge,
            ..pull_request(&pull).ok_or_else(unreadable)?
        };
        Ok(details(read, &pull, &reviews, connected))
    }

    fn commits(&self, root: &Path, number: u64) -> AppResult<Vec<PullCommit>> {
        let (owner, repo) = require_repo(root)?;
        let list = get_all(&format!("/repos/{owner}/{repo}/pulls/{number}/commits"))
            .map_err(|e| e.read_failure("Can't read its commits"))?;
        Ok(list
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(pull_commit)
            .collect())
    }

    fn options(&self, root: &Path) -> AppResult<PullRequestOptions> {
        let (owner, repo) = require_repo(root)?;
        let read = |what: &str| {
            get_all(&format!("/repos/{owner}/{repo}/{what}")).map_err(|e| e.read_failure("Can't read the repository's options"))
        };
        let (people, labels, branches) = thread::scope(|scope| {
            let people = scope.spawn(|| read("assignees"));
            let labels = scope.spawn(|| read("labels"));
            let branches = read("branches");
            (people.join(), labels.join(), branches)
        });
        let crashed = |_| AppError::internal("a GitHub request crashed");
        let names = |v: &Value| -> Vec<String> {
            let list = v.as_array().into_iter().flatten();
            list.filter_map(|b| b["name"].as_str().map(String::from))
                .collect()
        };
        Ok(PullRequestOptions {
            people: logins(&people.map_err(crashed)??),
            labels: label_list(&labels.map_err(crashed)??),
            branches: names(&branches?),
        })
    }

    fn edit(&self, root: &Path, number: u64, edit: PullEdit) -> AppResult<()> {
        let payload = edit_payload(&edit)?;
        if let Some(base) = payload["base"].as_str() {
            git::validate_branch_name(root, base)?;
        }
        let (owner, repo) = require_repo(root)?;
        let path = format!("/repos/{owner}/{repo}/pulls/{number}");
        send(Verb::Patch, &path, &payload).map(|_| ())
    }

    fn set_field(
        &self,
        root: &Path,
        number: u64,
        field: PullField,
        name: &str,
        on: bool,
    ) -> AppResult<()> {
        check_name(field, name)?;
        let (owner, repo) = require_repo(root)?;
        change_field((&owner, &repo), number, field, &[name.to_string()], on)
    }

    fn conversation(&self, root: &Path, number: u64) -> AppResult<Conversation> {
        let (owner, repo) = require_repo(root)?;
        conversation::fetch(&owner, &repo, number, &git::prefix(root))
    }

    fn comment(
        &self,
        root: &Path,
        number: u64,
        body: &str,
        thread: Option<&str>,
    ) -> AppResult<Option<String>> {
        let (owner, repo) = require_repo(root)?;
        conversation::comment(&owner, &repo, number, body, thread)
    }

    fn resolve(&self, _: &Path, _: u64, thread: &str, resolved: bool) -> AppResult<()> {
        conversation::resolve(thread, resolved)
    }

    fn act(&self, root: &Path, number: u64, action: PullAction) -> AppResult<()> {
        let (owner, repo) = require_repo(root)?;
        let path = format!("/repos/{owner}/{repo}/pulls/{number}");
        let set_state =
            |state: &str| send(Verb::Patch, &path, &json!({ "state": state })).map(|_| ());
        let mutation = match action {
            PullAction::Close => return set_state("closed"),
            PullAction::Reopen => return set_state("open"),
            PullAction::Ready => "markPullRequestReadyForReview",
            PullAction::Draft => "convertPullRequestToDraft",
        };
        // Drafts can only be toggled through GraphQL, which knows the PR by its node id.
        let unreadable = "Can't read that pull request";
        let pull = github_get(&path).map_err(|e| e.read_failure(unreadable))?;
        let id = pull["node_id"]
            .as_str()
            .ok_or_else(|| AppError::Network(unreadable.into()))?;
        let query = format!(
            "mutation($id: ID!) {{ {mutation}(input: {{ pullRequestId: $id }}) {{ clientMutationId }} }}"
        );
        graphql(&query, json!({ "id": id })).map(|_| ())
    }

    fn merge(&self, root: &Path, number: u64, method: MergeMethod, sha: &str) -> AppResult<()> {
        let body = merge_payload(method, sha)?;
        let (owner, repo) = require_repo(root)?;
        let path = format!("/repos/{owner}/{repo}/pulls/{number}/merge");
        send(Verb::Put, &path, &body).map(|_| ())
    }

    fn pipelines(&self, root: &Path, number: u64) -> AppResult<Vec<PipelineRun>> {
        let (owner, repo) = require_repo(root)?;
        pipeline::runs(root, &owner, &repo, number)
    }

    fn pipeline(&self, root: &Path, _: u64, sha: &str) -> AppResult<Vec<PipelineGroup>> {
        let (owner, repo) = require_repo(root)?;
        pipeline::fetch(root, &owner, &repo, sha)
    }

    fn act_on_run(&self, root: &Path, action: RunAction) -> AppResult<()> {
        let (owner, repo) = require_repo(root)?;
        let tail = match action {
            RunAction::Rerun { id } => format!("runs/{id}/rerun"),
            RunAction::RerunFailed { id } => format!("runs/{id}/rerun-failed-jobs"),
            RunAction::RerunJob { id } => format!("jobs/{id}/rerun"),
            RunAction::Stop { id } => format!("runs/{id}/cancel"),
        };
        let path = format!("/repos/{owner}/{repo}/actions/{tail}");
        send(Verb::Post, &path, &json!({})).map(|_| ())
    }

    fn plan(&self, root: &Path, branch: &str) -> AppResult<PullRequestPlan> {
        let facts = git::branch_facts(root, branch)?;
        let blocker = blocker(
            branch,
            &facts,
            github_repo(root).is_some(),
            github::read_token().is_some(),
        );
        Ok(PullRequestPlan {
            blocker,
            title: facts.last_subject,
            base: facts.default_branch.unwrap_or_default(),
            needs_push: facts.needs_push,
        })
    }

    fn create(
        &self,
        root: &Path,
        branch: &str,
        pull: &NewPullRequest,
    ) -> AppResult<Option<String>> {
        let (owner, repo) = require_repo(root)?;
        let path = format!("/repos/{owner}/{repo}/pulls");
        let opened = send(Verb::Post, &path, &create_payload(branch, pull))?;
        // It is open by now, so what fails from here must not read as if it wasn't.
        let number = opened["number"].as_u64();
        let failed: Vec<&str> = lists(pull)
            .into_iter()
            .filter(|(_, names)| !names.is_empty())
            .filter(|(field, names)| {
                !number.is_some_and(|number| {
                    change_field((&owner, &repo), number, *field, names, true).is_ok()
                })
            })
            .map(|(field, _)| match field {
                PullField::Reviewer => "reviewers",
                PullField::Assignee => "assignees",
                PullField::Label => "labels",
            })
            .collect();
        Ok((!failed.is_empty()).then(|| format!("Couldn't add the {}", failed.join(" or "))))
    }
}

/// Every item of one of GitHub's lists, up to `MAX_PAGES`.
fn get_all(path: &str) -> AppResult<Value> {
    all_pages(|page| github_get(&format!("{path}?per_page={PAGE_SIZE}&page={page}")))
}

/// Reads pages, the first one being 1, until one isn't full.
fn all_pages(read: impl Fn(usize) -> AppResult<Value>) -> AppResult<Value> {
    let mut items = Vec::new();
    for page in 1..=MAX_PAGES {
        let Value::Array(mut part) = read(page)? else {
            break;
        };
        let is_last = part.len() < PAGE_SIZE;
        items.append(&mut part);
        if is_last {
            break;
        }
    }
    Ok(Value::Array(items))
}

/// Tells whether an open or draft one has a last commit this machine lacks.
pub(crate) fn mark_newer(root: &Path, pr: PullRequest) -> PullRequest {
    let waiting = matches!(pr.state.as_str(), "open" | "draft");
    let newer = waiting
        && pr
            .head_sha
            .as_deref()
            .is_some_and(|sha| git::lacks_commit(root, sha));
    PullRequest { newer, ..pr }
}

/// A pull request of the list, with what its own answers say.
fn read_listed(owner: &str, repo: &str, item: &Value, connected: bool) -> Option<PullRequest> {
    let pr = pull_request(item)?;
    let ask_merge = connected && pr.state == "open";
    Some(PullRequest {
        checks: read_checks(owner, repo, item),
        merge: ask_merge
            .then(|| read_mergeability(owner, repo, pr.number))
            .flatten(),
        ..pr
    })
}

/// The checks of an open pull request's last commit.
fn read_checks(owner: &str, repo: &str, pull: &Value) -> Option<ChecksState> {
    if pull["state"].as_str() != Some("open") {
        return None;
    }
    pipeline::checks_state(owner, repo, pull["head"]["sha"].as_str()?)
}

/// `pull` is the pull request read on its own, `reviews` everything reviewers sent.
fn details(
    read: PullRequest,
    pull: &Value,
    reviews: &Value,
    can_edit: bool,
) -> PullRequestDetails {
    let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let count = |key: &str| {
        pull[key]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .unwrap_or_default()
    };
    PullRequestDetails {
        pull: read,
        // Written on the web it comes with Windows line ends.
        body: text(&pull["body"]).replace("\r\n", "\n"),
        author: pull["user"]["login"]
            .as_str()
            .unwrap_or("ghost")
            .to_string(),
        author_avatar: pull["user"]["avatar_url"].as_str().map(String::from),
        author_role: conversation::author_role(&pull["author_association"]),
        created_at: text(&pull["created_at"]),
        head: text(&pull["head"]["ref"]),
        base: text(&pull["base"]["ref"]),
        commits: count("commits"),
        files: count("changed_files"),
        additions: count("additions"),
        deletions: count("deletions"),
        reviewers: reviewers(pull, reviews),
        assignees: logins(&pull["assignees"]),
        labels: label_list(&pull["labels"]),
        can_edit,
    }
}

pub fn pull_commit(v: &Value) -> Option<PullCommit> {
    let text = |v: &Value| v.as_str().map(String::from);
    let written = &v["commit"];
    let message = written["message"].as_str().unwrap_or_default();
    Some(PullCommit {
        sha: text(&v["sha"])?,
        title: message.lines().next().unwrap_or_default().trim().to_string(),
        // The account when GitHub knows it, else the name git was given.
        author: text(&v["author"]["login"])
            .or_else(|| text(&written["author"]["name"]))
            .unwrap_or_else(|| "ghost".to_string()),
        avatar: text(&v["author"]["avatar_url"]),
        committed_at: text(&written["committer"]["date"]).unwrap_or_default(),
        url: text(&v["html_url"]).unwrap_or_default(),
    })
}

/// Who reviewed a pull request, with their last word, and who is still asked to.
fn reviewers(pull: &Value, reviews: &Value) -> Vec<Reviewer> {
    let mut shown: Vec<Reviewer> = Vec::new();
    let mut say = |name: &str, state: ReviewState| match shown.iter_mut().find(|r| r.name == name) {
        // Only talking doesn't take back a verdict.
        Some(_) if state == ReviewState::Commented => {}
        Some(known) => known.state = state,
        None => shown.push(Reviewer {
            name: name.to_string(),
            team: false,
            state,
        }),
    };
    let opener = pull["user"]["login"].as_str();
    // Oldest first, so the last one stands.
    for review in reviews.as_array().into_iter().flatten() {
        let name = review["user"]["login"].as_str();
        let state = conversation::review_state(&review["state"]);
        if let (Some(name), Some(state)) = (name.filter(|n| Some(*n) != opener), state) {
            say(name, state);
        }
    }
    for name in logins(&pull["requested_reviewers"]) {
        say(&name, ReviewState::Requested);
    }
    let teams = pull["requested_teams"].as_array().into_iter().flatten();
    shown.extend(teams.filter_map(|t| {
        Some(Reviewer {
            name: t["name"].as_str()?.to_string(),
            team: true,
            state: ReviewState::Requested,
        })
    }));
    shown
}

fn logins(users: &Value) -> Vec<String> {
    let users = users.as_array().into_iter().flatten();
    users
        .filter_map(|u| u["login"].as_str().map(String::from))
        .collect()
}

fn label_list(labels: &Value) -> Vec<Label> {
    let hex = |color: &str| color.len() == 6 && color.bytes().all(|b| b.is_ascii_hexdigit());
    let labels = labels.as_array().into_iter().flatten();
    labels
        .filter_map(|l| {
            let color = l["color"].as_str().filter(|c| hex(c)).unwrap_or("888888");
            Some(Label {
                name: l["name"].as_str()?.to_string(),
                color: color.to_string(),
            })
        })
        .collect()
}

/// The `owner/repo` of the folder's `origin`, when it is on github.com.
fn github_repo(root: &Path) -> Option<(String, String)> {
    git::origin_url(root).and_then(|u| parse_github_remote(&u))
}

fn require_repo(root: &Path) -> AppResult<(String, String)> {
    github_repo(root).ok_or_else(|| AppError::InvalidInput("No GitHub remote".into()))
}

fn branch_pulls_path(owner: &str, repo: &str, branch: &str) -> String {
    format!(
        "/repos/{owner}/{repo}/pulls?head={}&state=all&sort=updated&direction=desc&per_page={MAX_LISTED}",
        encode_query(&format!("{owner}:{branch}")),
    )
}

/// The merged one of a branch's pull requests that `has_head`, given its number and last commit.
/// `None` while another is open.
fn merged_pull(items: &[Value], has_head: impl Fn(u64, &str) -> bool) -> Option<u64> {
    if items.iter().any(|v| v["state"].as_str() == Some("open")) {
        return None;
    }
    items
        .iter()
        .filter(|v| v["merged_at"].is_string())
        .find_map(|v| {
            let number = v["number"].as_u64()?;
            has_head(number, v["head"]["sha"].as_str()?).then_some(number)
        })
}

fn pull_request(v: &Value) -> Option<PullRequest> {
    let state = if v["merged_at"].is_string() {
        "merged"
    } else if v["state"].as_str() == Some("closed") {
        "closed"
    } else if v["draft"].as_bool() == Some(true) {
        "draft"
    } else {
        "open"
    };
    Some(PullRequest {
        number: v["number"].as_u64()?,
        title: v["title"].as_str()?.trim().to_string(),
        url: v["html_url"].as_str()?.to_string(),
        state: state.to_string(),
        checks: None,
        merge: None,
        messages: None,
        head_sha: v["head"]["sha"].as_str().map(String::from),
        newer: false,
    })
}

/// What a pull request read on its own says about merging it; `None` unless it is open.
/// `methods` is empty when the answer doesn't tell them.
fn mergeability(v: &Value) -> Option<Mergeability> {
    if v["state"].as_str() != Some("open") || v["draft"].as_bool() == Some(true) {
        return None;
    }
    let state = match v["mergeable_state"].as_str() {
        _ if v["mergeable"].as_bool() == Some(false) => MergeState::Conflicts,
        Some("clean" | "has_hooks") => MergeState::Ready,
        Some("unstable") => MergeState::Unstable,
        Some("behind") => MergeState::Behind,
        Some("dirty") => MergeState::Conflicts,
        Some("unknown") | None => MergeState::Checking,
        Some(_) => MergeState::Blocked,
    };
    Some(Mergeability {
        state,
        methods: merge_methods(&v["base"]["repo"]),
        base: v["base"]["ref"].as_str()?.to_string(),
        head_sha: v["head"]["sha"].as_str()?.to_string(),
        reason: None,
    })
}

/// The ways of merging a repository allows; empty when it doesn't say.
fn merge_methods(repo: &Value) -> Vec<MergeMethod> {
    [
        ("allow_merge_commit", MergeMethod::Merge),
        ("allow_squash_merge", MergeMethod::Squash),
        ("allow_rebase_merge", MergeMethod::Rebase),
    ]
    .into_iter()
    .filter(|(key, _)| repo[key].as_bool() == Some(true))
    .map(|(_, method)| method)
    .collect()
}

/// Asks GitHub whether an open pull request can be merged, and how.
fn read_mergeability(owner: &str, repo: &str, number: u64) -> Option<Mergeability> {
    let pull = github_get(&format!("/repos/{owner}/{repo}/pulls/{number}")).ok()?;
    complete_mergeability(owner, repo, &pull)
}

/// What `pull` says about merging it, with the ways the repository allows.
fn complete_mergeability(owner: &str, repo: &str, pull: &Value) -> Option<Mergeability> {
    let mut merge = mergeability(pull)?;
    if merge.methods.is_empty() {
        merge.methods = github_get(&format!("/repos/{owner}/{repo}"))
            .map(|repo| merge_methods(&repo))
            .unwrap_or_default();
    }
    if merge.methods.is_empty() {
        // It didn't say: offer them all, and GitHub refuses one it doesn't allow.
        merge.methods = vec![MergeMethod::Merge, MergeMethod::Squash, MergeMethod::Rebase];
    }
    Some(merge)
}

fn merge_payload(method: MergeMethod, sha: &str) -> AppResult<Value> {
    if sha.len() < 40 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::InvalidInput("Invalid commit".into()));
    }
    Ok(json!({ "merge_method": method, "sha": sha }))
}

/// `owner/repo` of a github.com remote.
fn parse_github_remote(url: &str) -> Option<(String, String)> {
    let remote = remote::parse(url).filter(|r| r.host == "github.com")?;
    let (owner, repo) = remote.path.split_once('/')?;
    (!repo.contains('/')).then(|| (owner.to_string(), repo.to_string()))
}

/// Percent-encodes a query value, keeping `/` and `:` readable.
fn encode_query(value: &str) -> String {
    value
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' | b':' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::services::git::tests::Repo;

    fn new_pull(title: &str, base: &str) -> NewPullRequest {
        NewPullRequest {
            title: title.to_string(),
            body: " why \n".to_string(),
            base: base.to_string(),
            draft: true,
            reviewers: Vec::new(),
            assignees: Vec::new(),
            labels: Vec::new(),
        }
    }

    /// Records what was created, and whether origin had the branch by then.
    #[derive(Default)]
    struct Fake {
        blocker: Option<String>,
        created: Mutex<Vec<(String, bool)>>,
    }

    impl PullRequestProvider for Fake {
        fn for_branch(&self, _: &Path, _: &str) -> AppResult<Vec<PullRequest>> {
            unimplemented!()
        }
        fn merged(&self, _: &Path, _: &str) -> AppResult<Option<u64>> {
            unimplemented!()
        }
        fn details(&self, _: &Path, _: u64) -> AppResult<PullRequestDetails> {
            unimplemented!()
        }
        fn commits(&self, _: &Path, _: u64) -> AppResult<Vec<PullCommit>> {
            unimplemented!()
        }
        fn options(&self, _: &Path) -> AppResult<PullRequestOptions> {
            unimplemented!()
        }
        fn edit(&self, _: &Path, _: u64, _: PullEdit) -> AppResult<()> {
            unimplemented!()
        }
        fn set_field(&self, _: &Path, _: u64, _: PullField, _: &str, _: bool) -> AppResult<()> {
            unimplemented!()
        }
        fn conversation(&self, _: &Path, _: u64) -> AppResult<Conversation> {
            unimplemented!()
        }
        fn comment(
            &self,
            _: &Path,
            _: u64,
            _: &str,
            _: Option<&str>,
        ) -> AppResult<Option<String>> {
            unimplemented!()
        }
        fn resolve(&self, _: &Path, _: u64, _: &str, _: bool) -> AppResult<()> {
            unimplemented!()
        }
        fn act(&self, _: &Path, _: u64, _: PullAction) -> AppResult<()> {
            unimplemented!()
        }
        fn merge(&self, _: &Path, _: u64, _: MergeMethod, _: &str) -> AppResult<()> {
            unimplemented!()
        }
        fn pipelines(&self, _: &Path, _: u64) -> AppResult<Vec<PipelineRun>> {
            unimplemented!()
        }
        fn pipeline(&self, _: &Path, _: u64, _: &str) -> AppResult<Vec<PipelineGroup>> {
            unimplemented!()
        }
        fn act_on_run(&self, _: &Path, _: RunAction) -> AppResult<()> {
            unimplemented!()
        }
        fn plan(&self, root: &Path, branch: &str) -> AppResult<PullRequestPlan> {
            let facts = git::branch_facts(root, branch)?;
            Ok(PullRequestPlan {
                blocker: self.blocker.clone(),
                title: facts.last_subject,
                base: "main".to_string(),
                needs_push: facts.needs_push,
            })
        }
        fn create(
            &self,
            root: &Path,
            branch: &str,
            pull: &NewPullRequest,
        ) -> AppResult<Option<String>> {
            let pushed = !git::branch_facts(root, branch)?.needs_push;
            let mut created = self.created.lock().expect("lock");
            created.push((pull.title.clone(), pushed));
            Ok(None)
        }
    }

    #[test]
    fn long_lists_are_read_to_their_end() {
        let full = json!(vec![1; PAGE_SIZE]);
        let len = |list: AppResult<Value>| list.expect("read").as_array().map(Vec::len);
        let three = |page| Ok(if page < 3 { full.clone() } else { json!([1, 2]) });
        assert_eq!(len(all_pages(three)), Some(2 * PAGE_SIZE + 2));
        assert_eq!(len(all_pages(|_| Ok(json!([])))), Some(0));
        // A list without end is left at some point.
        assert_eq!(len(all_pages(|_| Ok(full.clone()))), Some(MAX_PAGES * PAGE_SIZE));
        // Part of a list would pass for all of it.
        let broken = |page| match page {
            1 => Ok(full.clone()),
            _ => Err(AppError::Network("offline".into())),
        };
        assert!(all_pages(broken).is_err());
    }

    fn feature_repo() -> Repo {
        let repo = Repo::new();
        repo.add_origin();
        repo.git(&["switch", "-q", "-c", "feat/x"]);
        repo.write("a.txt", "two\n");
        repo.commit("second");
        repo
    }

    #[test]
    fn a_branch_is_merged_until_it_has_something_new() {
        let merged = json!({ "number": 7, "state": "closed", "merged_at": "2026-12-22T10:00:00Z", "head": { "sha": "a" } });
        let closed = json!({ "number": 6, "state": "closed", "merged_at": null, "head": { "sha": "a" } });
        let open = json!({ "number": 8, "state": "open", "merged_at": null, "head": { "sha": "b" } });
        let at_a = |_: u64, sha: &str| sha == "a";
        assert_eq!(merged_pull(&[closed.clone(), merged.clone()], at_a), Some(7));
        assert_eq!(merged_pull(std::slice::from_ref(&merged), |_, _| false), None);
        assert_eq!(merged_pull(&[open, merged], at_a), None);
        assert_eq!(merged_pull(&[closed], at_a), None);
    }

    #[test]
    fn commits_tell_their_title_and_author() {
        let v = json!({
            "sha": "abc", "html_url": "https://github.com/o/r/commit/abc",
            "author": { "login": "ana", "avatar_url": "https://a/1" },
            "commit": {
                "message": "feat: x\r\n\r\nWhy\r\nand how",
                "author": { "name": "Ana B" },
                "committer": { "date": "2026-01-01T00:00:00Z" },
            },
        });
        let commit = pull_commit(&v).expect("commit");
        assert_eq!(commit.title, "feat: x");
        assert_eq!((commit.author.as_str(), commit.avatar.as_deref()), ("ana", Some("https://a/1")));
        // An email GitHub doesn't know has only the name git was given.
        let stranger = json!({ "sha": "b", "author": null, "commit": v["commit"].clone() });
        let commit = pull_commit(&stranger).expect("commit");
        assert_eq!((commit.author.as_str(), commit.avatar), ("Ana B", None));
    }

    #[test]
    fn opening_pushes_the_branch_first() {
        let repo = feature_repo();
        let fake = Fake::default();
        open(&fake, &repo.root(), "feat/x", new_pull(" Title ", "main")).expect("opened");
        let created = fake.created.lock().expect("lock");
        assert_eq!(*created, [("Title".to_string(), true)]);
    }

    #[test]
    fn a_blocked_or_invalid_pull_request_pushes_nothing() {
        let repo = feature_repo();
        let blocked = Fake {
            blocker: Some("Connect GitHub in Settings".to_string()),
            ..Fake::default()
        };
        let fine = Fake::default();
        let root = repo.root();
        for (fake, pull) in [
            (&blocked, new_pull("t", "main")),
            (&fine, new_pull("  ", "main")),
            (&fine, new_pull("t", "-x")),
            (
                &fine,
                NewPullRequest {
                    reviewers: vec!["a/b".to_string()],
                    ..new_pull("t", "main")
                },
            ),
        ] {
            assert!(matches!(
                open(fake, &root, "feat/x", pull),
                Err(AppError::InvalidInput(_))
            ));
        }
        assert!(git::branch_facts(&root, "feat/x").expect("facts").needs_push);
        assert!(blocked.created.lock().expect("lock").is_empty());
        assert!(fine.created.lock().expect("lock").is_empty());
    }

    #[test]
    fn a_new_pull_request_is_trimmed_and_checked() {
        let checked = |pull| validate_new_pull("feat/x", pull);
        let pull = checked(new_pull(" Title ", " main ")).expect("valid");
        assert_eq!(
            (pull.title.as_str(), pull.body.as_str(), pull.base.as_str()),
            ("Title", "why", "main")
        );
        assert!(checked(new_pull("", "main")).is_err());
        assert!(checked(new_pull("t", "")).is_err());
        assert!(checked(new_pull("t", "feat/x")).is_err());
        assert!(checked(new_pull(&"é".repeat(256), "main")).is_ok());
        assert!(checked(new_pull(&"é".repeat(257), "main")).is_err());
        let mut long = new_pull("t", "main");
        long.body = "a".repeat(65_537);
        assert!(checked(long).is_err());
    }

    #[test]
    fn the_payload_names_head_and_base() {
        assert_eq!(
            create_payload("feat/x", &new_pull("Title", "main")),
            json!({ "title": "Title", "body": " why \n", "head": "feat/x", "base": "main", "draft": true })
        );
    }

    #[test]
    fn says_why_a_branch_cannot_have_a_pull_request() {
        let why = |branch: &str, commits, on_github, connected| {
            let facts = git::BranchFacts {
                default_branch: Some("main".to_string()),
                commits,
                needs_push: false,
                last_subject: String::new(),
            };
            blocker(branch, &facts, on_github, connected)
        };
        let some = |s: &str| Some(s.to_string());
        assert_eq!(why("feat/x", Some(1), true, true), None);
        assert_eq!(why("feat/x", None, true, true), None);
        assert_eq!(why("feat/x", Some(1), false, false), some("No GitHub remote"));
        assert_eq!(why("main", Some(1), true, true), some("On the default branch"));
        assert_eq!(
            why("feat/x", Some(1), true, false),
            some("Connect GitHub in Settings")
        );
        assert_eq!(why("feat/x", Some(0), true, true), some("No commits over main"));
    }

    #[test]
    fn reviewers_show_their_last_word_until_asked_again() {
        let review = |login: &str, state: &str| json!({ "user": { "login": login }, "state": state });
        let pull = json!({
            "user": { "login": "ana" },
            "requested_reviewers": [{ "login": "eve" }, { "login": "Dan" }],
            "requested_teams": [{ "name": "Core" }],
        });
        let reviews = json!([
            review("bob", "CHANGES_REQUESTED"),
            review("cat", "COMMENTED"),
            review("bob", "APPROVED"),
            // Talking after an approval doesn't take it back.
            review("bob", "COMMENTED"),
            review("eve", "APPROVED"),
            // Who opened it answers comments through reviews too.
            review("ana", "COMMENTED"),
            review("fay", "PENDING"),
            json!({ "user": null, "state": "COMMENTED" }),
        ]);
        let shown: Vec<_> = reviewers(&pull, &reviews)
            .into_iter()
            .map(|r| (r.name, r.team, r.state))
            .collect();
        let person = |name: &str, state| (name.to_string(), false, state);
        assert_eq!(
            shown,
            [
                person("bob", ReviewState::Approved),
                person("cat", ReviewState::Commented),
                person("eve", ReviewState::Requested),
                person("Dan", ReviewState::Requested),
                ("Core".to_string(), true, ReviewState::Requested),
            ]
        );
    }

    #[test]
    fn each_list_changes_through_its_own_request() {
        let request = |field, name: &str, on| field_request(7, field, &[name.to_string()], on);
        assert_eq!(
            request(PullField::Reviewer, "bob", true),
            (Verb::Post, "pulls/7/requested_reviewers".into(), json!({ "reviewers": ["bob"] }))
        );
        assert_eq!(
            request(PullField::Assignee, "bob", false),
            (Verb::Delete, "issues/7/assignees".into(), json!({ "assignees": ["bob"] }))
        );
        assert_eq!(
            request(PullField::Label, "a/b c", true),
            (Verb::Post, "issues/7/labels".into(), json!({ "labels": ["a/b c"] }))
        );
        assert_eq!(
            request(PullField::Label, "a/b c", false),
            (Verb::Delete, "issues/7/labels/a%2Fb%20c".into(), json!({}))
        );
        let issue = json!({ "assignees": [{ "login": "Bob" }] });
        assert!(assigned(&issue, &["bob".to_string()]));
        assert!(!assigned(&issue, &["eve".to_string()]));
    }

    #[test]
    fn only_names_github_knows_are_sent() {
        assert!(check_name(PullField::Reviewer, "ana-b_1").is_ok());
        assert!(check_name(PullField::Assignee, "helper[bot]").is_ok());
        assert!(check_name(PullField::Assignee, "a/b").is_err());
        assert!(check_name(PullField::Reviewer, "").is_err());
        assert!(check_name(PullField::Label, "good first issue 🎉").is_ok());
        assert!(check_name(PullField::Label, "..").is_err());
        assert!(check_name(PullField::Label, "a\nb").is_err());
    }

    #[test]
    fn an_edit_only_sends_what_changed() {
        let edit = |title: Option<&str>, body: Option<&str>, base: Option<&str>| {
            edit_payload(&PullEdit {
                title: title.map(String::from),
                body: body.map(String::from),
                base: base.map(String::from),
            })
        };
        assert_eq!(edit(Some(" T "), None, None).expect("valid"), json!({ "title": "T" }));
        // A description can be emptied, a title or a base can't.
        assert_eq!(
            edit(None, Some(" "), Some("dev")).expect("valid"),
            json!({ "body": "", "base": "dev" })
        );
        assert!(edit(Some(" "), None, None).is_err());
        assert!(edit(None, None, Some("")).is_err());
        assert!(edit(None, None, None).is_err());
    }

    #[test]
    fn labels_come_with_a_color_that_is_one() {
        let list = json!([{ "name": "bug", "color": "D73A4A" }, { "name": "odd", "color": "red;" }]);
        let colors: Vec<_> = label_list(&list).into_iter().map(|l| l.color).collect();
        assert_eq!(colors, ["D73A4A", "888888"]);
    }

    #[test]
    fn reads_the_repo_from_github_remotes() {
        let expected = Some(("o".to_string(), "r".to_string()));
        assert_eq!(parse_github_remote("git@github.com:o/r.git"), expected);
        assert_eq!(parse_github_remote("https://github.com/o/r"), expected);
        assert_eq!(
            parse_github_remote("ssh://git@github.com/o/r.git"),
            expected
        );
        assert_eq!(parse_github_remote("https://gitlab.com/o/r.git"), None);
        assert_eq!(parse_github_remote("https://github.com/o/r/extra"), None);
    }

    #[test]
    fn a_closed_draft_is_closed() {
        let state = |v: Value| {
            let mut pr = json!({ "number": 1, "title": "t", "html_url": "u" });
            pr.as_object_mut()
                .unwrap()
                .extend(v.as_object().unwrap().clone());
            pull_request(&pr).unwrap().state
        };
        assert_eq!(state(json!({ "state": "open" })), "open");
        assert_eq!(state(json!({ "state": "open", "draft": true })), "draft");
        assert_eq!(state(json!({ "state": "closed", "draft": true })), "closed");
        assert_eq!(
            state(json!({ "state": "closed", "merged_at": "2026-01-01T00:00:00Z" })),
            "merged"
        );
    }

    #[test]
    fn github_says_whether_an_open_pull_request_can_be_merged() {
        let state = |mergeable: Value, word: &str| {
            mergeability(&json!({
                "state": "open",
                "mergeable": mergeable,
                "mergeable_state": word,
                "head": { "sha": "abc" },
                "base": { "ref": "main", "repo": {} },
            }))
            .map(|m| m.state)
        };
        assert_eq!(state(json!(true), "clean"), Some(MergeState::Ready));
        assert_eq!(state(json!(true), "has_hooks"), Some(MergeState::Ready));
        assert_eq!(state(json!(true), "unstable"), Some(MergeState::Unstable));
        assert_eq!(state(json!(true), "blocked"), Some(MergeState::Blocked));
        assert_eq!(state(json!(true), "behind"), Some(MergeState::Behind));
        assert_eq!(state(json!(false), "dirty"), Some(MergeState::Conflicts));
        assert_eq!(state(json!(false), "unknown"), Some(MergeState::Conflicts));
        assert_eq!(state(json!(null), "unknown"), Some(MergeState::Checking));
        // A word it doesn't know yet never reads as ready.
        assert_eq!(state(json!(true), "new_word"), Some(MergeState::Blocked));
    }

    #[test]
    fn only_an_open_pull_request_can_be_merged() {
        let base = json!({ "ref": "main", "repo": { "allow_squash_merge": true } });
        let head = json!({ "sha": "abc" });
        let read = |state: &str, draft: bool| {
            mergeability(&json!({
                "state": state, "draft": draft, "mergeable": true,
                "mergeable_state": "clean", "head": head, "base": base,
            }))
        };
        assert_eq!(
            read("open", false),
            Some(Mergeability {
                state: MergeState::Ready,
                methods: vec![MergeMethod::Squash],
                base: "main".to_string(),
                head_sha: "abc".to_string(),
                reason: None,
            })
        );
        assert_eq!(read("open", true), None);
        assert_eq!(read("closed", false), None);
    }

    #[test]
    fn a_repository_tells_the_ways_it_merges() {
        let all = json!({
            "allow_merge_commit": true, "allow_squash_merge": true, "allow_rebase_merge": true,
        });
        assert_eq!(
            merge_methods(&all),
            [MergeMethod::Merge, MergeMethod::Squash, MergeMethod::Rebase]
        );
        let some = json!({ "allow_merge_commit": false, "allow_rebase_merge": true });
        assert_eq!(merge_methods(&some), [MergeMethod::Rebase]);
        assert!(merge_methods(&json!({})).is_empty());
    }

    #[test]
    fn merging_names_the_commit_that_was_shown() {
        let sha = "a".repeat(40);
        assert_eq!(
            merge_payload(MergeMethod::Squash, &sha).expect("valid"),
            json!({ "merge_method": "squash", "sha": sha })
        );
        assert!(merge_payload(MergeMethod::Merge, "").is_err());
        assert!(merge_payload(MergeMethod::Merge, "main").is_err());
    }

    #[test]
    fn encodes_branch_names_for_a_query() {
        assert_eq!(encode_query("o:feat/a b&c#1"), "o:feat/a%20b%26c%231");
    }
}
