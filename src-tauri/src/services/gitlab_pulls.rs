//! GitLab's merge requests as the app's pull requests: the `PullRequestProvider` of gitlab.com and
//! the connected host. Everything goes to the project of the folder's `origin`. Answers are read
//! leniently: a field that is missing or unknown never fails a read. Plain Rust, no Tauri types.

use std::path::Path;
use std::sync::Arc;
use std::thread;

use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::models::{
    ChecksState, Conversation, Label, MergeMethod, MergeState, Mergeability, NewPullRequest,
    PipelineGroup, PipelineRun, PullAction, PullCommit, PullEdit, PullField, PullRequest,
    PullRequestDetails, PullRequestOptions, PullRequestPlan, RunAction,
};
use crate::services::gitlab::{encode, Client, Gitlab, Method};
use crate::services::pulls::PullRequestProvider;
use crate::services::{git, remote};

/// Most merge requests the overview lists for one branch.
const MAX_LISTED: usize = 5;
/// The ways GitLab writes that a title is a draft's.
const DRAFT_PREFIXES: &[&str] = &["draft:", "[draft]", "(draft)"];

/// The project of a folder's `origin`, with the sign-in for its host.
pub(crate) struct Project {
    pub client: Client,
    /// `group/subgroup/project`.
    pub path: String,
}

impl Project {
    /// The API path of something of the project; `tail` starts with `/` or is empty.
    pub fn api(&self, tail: &str) -> String {
        format!("/projects/{}{tail}", encode(&self.path))
    }

    pub fn mr_api(&self, number: u64, tail: &str) -> String {
        self.api(&format!("/merge_requests/{number}{tail}"))
    }

    pub fn request(&self, number: u64) -> AppResult<Value> {
        self.client.get(&self.mr_api(number, ""), &[])
    }

    /// A page of the project on the web.
    pub fn web(&self, tail: &str) -> String {
        format!("https://{}/{}{tail}", self.client.host(), self.path)
    }

    /// An address GitLab gave, kept only when it is on the project's own host.
    pub fn own_url(&self, value: &Value) -> Option<String> {
        let url = value.as_str()?;
        let own = format!("https://{}/", self.client.host());
        url.to_ascii_lowercase()
            .starts_with(&own.to_ascii_lowercase())
            .then(|| url.to_string())
    }

    fn update(&self, number: u64, body: &Value) -> AppResult<Value> {
        self.client.put(&self.mr_api(number, ""), body)
    }

    /// The merge requests of `branch` that stay in this project, newest first: forks share
    /// branch names.
    fn branch_requests(&self, branch: &str) -> AppResult<Vec<Value>> {
        let mut list = self.client.get_all(
            &self.api("/merge_requests"),
            &[
                ("source_branch", branch),
                ("state", "all"),
                ("order_by", "updated_at"),
                ("sort", "desc"),
            ],
        )?;
        list.retain(|mr| mr["source_project_id"] == mr["target_project_id"]);
        Ok(list)
    }

    /// Whether merge request `number` ever had commit `head`, also before GitLab rebased it.
    fn had_head(&self, number: u64, head: &str) -> bool {
        let has = |tail: &str, key: &str| {
            self.client
                .get_all(&self.mr_api(number, tail), &[])
                .is_ok_and(|list| list.iter().any(|item| item[key].as_str() == Some(head)))
        };
        has("/commits", "id") || has("/versions", "head_commit_sha")
    }

    /// The id of each of `names`, and those nobody has.
    fn user_ids(&self, names: &[String]) -> AppResult<(Vec<u64>, Vec<String>)> {
        let mut ids = Vec::new();
        let mut unknown = Vec::new();
        for name in names {
            let found = self.client.get("/users", &[("username", name)])?;
            match found[0]["id"].as_u64() {
                Some(id) => ids.push(id),
                None => unknown.push(name.clone()),
            }
        }
        Ok((ids, unknown))
    }
}

/// Merge requests of the connected GitLab.
pub struct GitlabPullRequests {
    gitlab: Arc<Gitlab>,
}

impl GitlabPullRequests {
    pub fn new(gitlab: Arc<Gitlab>) -> Self {
        Self { gitlab }
    }

    /// The host and project path of the folder, when its GitLab is the connected one.
    fn target(&self, root: &Path) -> Option<(String, String)> {
        let connected = self.gitlab.host()?;
        let origin = remote::read(root)?;
        remote::is_on(&origin, &connected).then_some((connected, origin.path))
    }

    fn project(&self, root: &Path) -> AppResult<Project> {
        let (host, path) = self
            .target(root)
            .ok_or_else(|| AppError::InvalidInput("Connect GitLab in Settings".into()))?;
        let client = self.gitlab.client(&host)?;
        Ok(Project { client, path })
    }
}

impl PullRequestProvider for GitlabPullRequests {
    fn for_branch(&self, root: &Path, branch: &str) -> AppResult<Vec<PullRequest>> {
        if self.target(root).is_none() {
            return Ok(Vec::new());
        }
        let project = &self.project(root)?;
        let mut listed = project.branch_requests(branch)?;
        listed.truncate(MAX_LISTED);
        let any_open = listed.iter().any(|mr| mr["state"] == "opened");
        // It says the ways of merging.
        let settings = &any_open
            .then(|| project.client.get(&project.api(""), &[]).ok())
            .flatten()
            .unwrap_or_default();
        Ok(thread::scope(|scope| {
            let reads: Vec<_> = listed
                .iter()
                .map(|item| scope.spawn(move || read_listed(project, item, settings)))
                .collect();
            reads
                .into_iter()
                .filter_map(|read| read.join().ok().flatten())
                .collect()
        }))
    }

    fn merged(&self, root: &Path, branch: &str) -> AppResult<Option<u64>> {
        if self.target(root).is_none() {
            return Ok(None);
        }
        let Some(head) = git::head_sha(root) else {
            return Ok(None);
        };
        let project = self.project(root)?;
        let listed = project.branch_requests(branch)?;
        Ok(merged_request(&listed, |number, sha| {
            // A rebase on GitLab, or commits never fetched: then its lists tell.
            git::head_is_within(root, sha) == Some(true) || project.had_head(number, &head)
        }))
    }

    fn details(&self, _root: &Path, _number: u64) -> AppResult<PullRequestDetails> {
        Err(not_yet())
    }

    fn commits(&self, _root: &Path, _number: u64) -> AppResult<Vec<PullCommit>> {
        Err(not_yet())
    }

    fn options(&self, root: &Path) -> AppResult<PullRequestOptions> {
        let project = &self.project(root)?;
        let read = |tail: &str| project.client.get_all(&project.api(tail), &[]);
        let (people, labels, branches) = thread::scope(|scope| {
            let people = scope.spawn(|| read("/users"));
            let labels = scope.spawn(|| read("/labels"));
            let branches = read("/repository/branches");
            (people.join(), labels.join(), branches)
        });
        let crashed = |_| AppError::internal("a GitLab request crashed");
        let strings = |list: &[Value], key: &str| -> Vec<String> {
            list.iter()
                .filter_map(|item| item[key].as_str().map(String::from))
                .collect()
        };
        Ok(PullRequestOptions {
            people: strings(&people.map_err(crashed)??, "username"),
            labels: labels.map_err(crashed)??.iter().filter_map(label).collect(),
            branches: strings(&branches?, "name"),
        })
    }

    fn edit(&self, _root: &Path, _number: u64, _edit: PullEdit) -> AppResult<()> {
        Err(not_yet())
    }

    fn set_field(
        &self,
        _root: &Path,
        _number: u64,
        _field: PullField,
        _name: &str,
        _on: bool,
    ) -> AppResult<()> {
        Err(not_yet())
    }

    fn conversation(&self, _root: &Path, _number: u64) -> AppResult<Conversation> {
        Err(not_yet())
    }

    fn comment(
        &self,
        _root: &Path,
        _number: u64,
        _body: &str,
        _thread: Option<&str>,
    ) -> AppResult<Option<String>> {
        Err(not_yet())
    }

    fn resolve(&self, _thread: &str, _resolved: bool) -> AppResult<()> {
        Err(not_yet())
    }

    fn act(&self, root: &Path, number: u64, action: PullAction) -> AppResult<()> {
        let project = self.project(root)?;
        let body = match action {
            PullAction::Close => json!({ "state_event": "close" }),
            PullAction::Reopen => json!({ "state_event": "reopen" }),
            // A draft is a title that says so.
            PullAction::Ready | PullAction::Draft => {
                let request = project.request(number)?;
                let title = request["title"]
                    .as_str()
                    .ok_or_else(|| AppError::Network("Can't read that merge request".into()))?;
                let title = match action {
                    PullAction::Draft => drafted(title),
                    _ => plain_title(title).to_string(),
                };
                json!({ "title": title })
            }
        };
        project.update(number, &body).map(|_| ())
    }

    fn merge(&self, root: &Path, number: u64, method: MergeMethod, sha: &str) -> AppResult<()> {
        if !git::is_sha(sha) {
            return Err(AppError::InvalidInput("Invalid commit".into()));
        }
        let project = self.project(root)?;
        let request = project.request(number)?;
        let newer = || AppError::Network("A newer commit was pushed".into());
        if request["sha"].as_str().is_some_and(|head| head != sha) {
            return Err(newer());
        }
        let squash = method == MergeMethod::Squash;
        // The merge call can turn squashing on, not off.
        if !squash && request["squash"].as_bool() == Some(true) {
            project.update(number, &json!({ "squash": false }))?;
        }
        let body = json!({ "sha": sha, "squash": squash });
        project
            .client
            .send(
                Method::Put,
                &project.mr_api(number, "/merge"),
                &[],
                Some(&body),
            )
            .map(|_| ())
            .map_err(|failure| {
                let said = |message: &str| AppError::Network(message.to_string());
                match failure.status {
                    // Not a dead sign-in: this account may not merge.
                    Some(401) => {
                        let base = request["target_branch"].as_str().unwrap_or("the base");
                        said(&format!("You can't merge into {base}"))
                    }
                    Some(405) => said("GitLab doesn't allow it yet"),
                    Some(409) => newer(),
                    Some(422) => said("GitLab couldn't merge it"),
                    _ => failure.error,
                }
            })
    }

    fn pipelines(&self, _root: &Path, _number: u64) -> AppResult<Vec<PipelineRun>> {
        Err(not_yet())
    }

    fn pipeline(&self, _root: &Path, _sha: &str) -> AppResult<Vec<PipelineGroup>> {
        Err(not_yet())
    }

    fn act_on_run(&self, _root: &Path, _action: RunAction) -> AppResult<()> {
        Err(not_yet())
    }

    fn plan(&self, root: &Path, branch: &str) -> AppResult<PullRequestPlan> {
        let facts = git::branch_facts(root, branch)?;
        let default = facts.default_branch.as_deref();
        let blocker = if default == Some(branch) {
            Some("On the default branch".into())
        } else if self.target(root).is_none() {
            Some("Connect GitLab in Settings".into())
        } else if facts.commits == Some(0) {
            Some(format!("No commits over {}", default.unwrap_or_default()))
        } else {
            None
        };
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
        let project = self.project(root)?;
        let (reviewers, mut left) = project.user_ids(&pull.reviewers)?;
        let (assignees, unknown) = project.user_ids(&pull.assignees)?;
        left.extend(unknown);
        let title = if pull.draft {
            drafted(&pull.title)
        } else {
            pull.title.clone()
        };
        let body = json!({
            "source_branch": branch,
            "target_branch": pull.base,
            "title": title,
            "description": pull.body,
            "reviewer_ids": reviewers,
            "assignee_ids": assignees,
            "labels": pull.labels.join(","),
        });
        let opened = project
            .client
            .send(
                Method::Post,
                &project.api("/merge_requests"),
                &[],
                Some(&body),
            )
            .map_err(|failure| match failure.status {
                Some(409) => AppError::InvalidInput("A merge request is already open".into()),
                _ => failure.error,
            })?
            .body;
        // A plan may keep only one reviewer and one assignee, without a word.
        for (names, key) in [
            (&pull.reviewers, "reviewers"),
            (&pull.assignees, "assignees"),
        ] {
            if let Some(kept) = opened[key].as_array() {
                left.extend(
                    names
                        .iter()
                        .filter(|name| !kept.iter().any(|user| is_user(user, name)))
                        .cloned(),
                );
            }
        }
        left.sort();
        left.dedup();
        Ok((!left.is_empty()).then(|| format!("Couldn't add {}", left.join(", "))))
    }
}

/// Until the dialog reads GitLab.
fn not_yet() -> AppError {
    AppError::InvalidInput("Open it on GitLab".into())
}

fn is_user(user: &Value, name: &str) -> bool {
    user["username"]
        .as_str()
        .is_some_and(|known| known.eq_ignore_ascii_case(name))
}

/// The title without what marks it as a draft.
pub(crate) fn plain_title(title: &str) -> &str {
    let mut title = title.trim();
    loop {
        let rest = DRAFT_PREFIXES.iter().find_map(|prefix| {
            let start = title.get(..prefix.len())?;
            start
                .eq_ignore_ascii_case(prefix)
                .then(|| title[prefix.len()..].trim_start())
        });
        match rest {
            Some(rest) => title = rest,
            None => return title,
        }
    }
}

pub(crate) fn drafted(title: &str) -> String {
    format!("Draft: {}", plain_title(title))
}

pub(crate) fn is_draft(request: &Value) -> bool {
    request["draft"].as_bool() == Some(true) || request["work_in_progress"].as_bool() == Some(true)
}

/// A label with its colour as six hex digits.
pub(crate) fn label(value: &Value) -> Option<Label> {
    let color = value["color"]
        .as_str()
        .and_then(|c| c.strip_prefix('#'))
        .filter(|c| c.bytes().all(|b| b.is_ascii_hexdigit()));
    let color = match color {
        Some(c) if c.len() == 6 => c.to_string(),
        Some(c) if c.len() == 3 => c.chars().flat_map(|c| [c, c]).collect(),
        _ => "888888".to_string(),
    };
    Some(Label {
        name: value["name"].as_str()?.to_string(),
        color,
    })
}

/// `None` for what isn't a merge request.
pub(crate) fn pull_request(project: &Project, request: &Value) -> Option<PullRequest> {
    let number = request["iid"].as_u64()?;
    let state = match request["state"].as_str() {
        Some("merged") => "merged",
        Some("closed") => "closed",
        _ if is_draft(request) => "draft",
        // `locked` is one being merged.
        _ => "open",
    };
    Some(PullRequest {
        number,
        title: plain_title(request["title"].as_str()?).to_string(),
        url: project
            .own_url(&request["web_url"])
            .unwrap_or_else(|| project.web(&format!("/-/merge_requests/{number}"))),
        state: state.to_string(),
        checks: None,
        merge: None,
        messages: None,
    })
}

/// A merge request of the list, with what its own answer says when it is open.
fn read_listed(project: &Project, item: &Value, settings: &Value) -> Option<PullRequest> {
    let listed = pull_request(project, item)?;
    if item["state"] != "opened" {
        return Some(listed);
    }
    let Ok(request) = project.request(listed.number) else {
        return Some(listed);
    };
    Some(PullRequest {
        checks: checks(&request),
        merge: mergeability(&request, settings),
        ..listed
    })
}

/// How a pipeline went, in the app's three words; `None` when that says nothing.
pub(crate) fn pipeline_state(status: &Value) -> Option<ChecksState> {
    match status.as_str()? {
        "success" => Some(ChecksState::Passed),
        "failed" => Some(ChecksState::Failed),
        "created"
        | "waiting_for_resource"
        | "preparing"
        | "waiting_for_callback"
        | "pending"
        | "running"
        | "canceling"
        | "scheduled" => Some(ChecksState::Running),
        _ => None,
    }
}

/// The checks of an open merge request's last commit.
pub(crate) fn checks(request: &Value) -> Option<ChecksState> {
    if request["state"] != "opened" {
        return None;
    }
    let pipeline = &request["head_pipeline"];
    // One that runs on the merged result, or on a merge train, has a commit of its own.
    let own = format!("refs/merge-requests/{}/", request["iid"].as_u64()?);
    let is_current = pipeline["sha"] == request["sha"]
        || pipeline["ref"]
            .as_str()
            .is_some_and(|r| r.starts_with(&own));
    is_current
        .then(|| pipeline_state(&pipeline["status"]))
        .flatten()
}

/// The ways of merging the project allows, the one the merge request starts on first. GitLab
/// decides between a merge commit and a fast-forward (`Rebase` here) for the whole project.
fn methods(request: &Value, settings: &Value) -> Vec<MergeMethod> {
    let keep = if settings["merge_method"] == "ff" {
        MergeMethod::Rebase
    } else {
        MergeMethod::Merge
    };
    let squashes = request["squash_on_merge"]
        .as_bool()
        .or_else(|| request["squash"].as_bool())
        == Some(true);
    match settings["squash_option"].as_str() {
        Some("never") => vec![keep],
        Some("always") => vec![MergeMethod::Squash],
        _ if squashes => vec![MergeMethod::Squash, keep],
        _ => vec![keep, MergeMethod::Squash],
    }
}

/// What GitLab says about merging it; `None` unless it is open and not a draft.
pub(crate) fn mergeability(request: &Value, settings: &Value) -> Option<Mergeability> {
    if request["state"] != "opened" || is_draft(request) {
        return None;
    }
    let base = request["target_branch"].as_str()?.to_string();
    let blocked = |reason: &str| (MergeState::Blocked, Some(reason.to_string()));
    let ready = || match checks(request) {
        Some(ChecksState::Failed | ChecksState::Running) => (MergeState::Unstable, None),
        _ => (MergeState::Ready, None),
    };
    let (mut state, mut reason) = match request["detailed_merge_status"].as_str() {
        _ if request["has_conflicts"].as_bool() == Some(true) => (MergeState::Conflicts, None),
        Some("mergeable") => ready(),
        Some("checking" | "unchecked" | "preparing" | "approvals_syncing") => {
            (MergeState::Checking, None)
        }
        Some("conflict") => (MergeState::Conflicts, None),
        Some("need_rebase") => (MergeState::Behind, None),
        Some("ci_must_pass") => blocked("The pipeline must pass"),
        Some("ci_still_running") => blocked("The pipeline is still running"),
        Some("discussions_not_resolved") => blocked("Threads must be resolved"),
        Some("draft_status") => blocked("It's a draft"),
        Some("not_approved") => blocked("Needs an approval"),
        Some("requested_changes") => blocked("Changes were requested"),
        Some(_) => blocked("GitLab doesn't allow it yet"),
        // Older servers only have this.
        None => match request["merge_status"].as_str() {
            Some("can_be_merged") => ready(),
            Some("cannot_be_merged") => (MergeState::Conflicts, None),
            _ => (MergeState::Checking, None),
        },
    };
    if matches!(state, MergeState::Ready | MergeState::Unstable) {
        if request["user"]["can_merge"].as_bool() == Some(false) {
            (state, reason) = blocked(&format!("You can't merge into {base}"));
        } else if settings["merge_trains_enabled"].as_bool() == Some(true) {
            (state, reason) = blocked("Merge trains only work on GitLab");
        }
    }
    Some(Mergeability {
        state,
        methods: methods(request, settings),
        base,
        head_sha: request["sha"].as_str()?.to_string(),
        reason,
    })
}

/// The merged one of a branch's merge requests that `has_head`, given its number and last commit.
/// `None` while another is open.
fn merged_request(items: &[Value], has_head: impl Fn(u64, &str) -> bool) -> Option<u64> {
    let is = |v: &Value, state: &str| v["state"].as_str() == Some(state);
    if items.iter().any(|v| is(v, "opened") || is(v, "locked")) {
        return None;
    }
    items.iter().filter(|v| is(v, "merged")).find_map(|v| {
        let number = v["iid"].as_u64()?;
        has_head(number, v["sha"].as_str()?).then_some(number)
    })
}
