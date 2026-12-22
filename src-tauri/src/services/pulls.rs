//! The pull requests of a branch, their checks and what can be done to them.
//! `PullRequestProvider` is the strategy interface; the app injects one implementation at
//! startup (`GithubPullRequests`). Plain Rust, no Tauri types.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::models::{
    MergeMethod, MergeState, Mergeability, NewPullRequest, Pipeline, PullAction, PullRequest,
    PullRequestPlan, RerunTarget,
};
use crate::services::link_info::{github_get, valid_name};
use crate::services::{git, github, pipeline};

/// Most pull requests the overview lists for one branch.
const MAX_LISTED: usize = 5;
const API: &str = "https://api.github.com";
const WRITE_TIMEOUT: Duration = Duration::from_secs(15);
/// GitHub's own limits, in characters.
const MAX_TITLE: usize = 256;
const MAX_BODY: usize = 65_536;

pub trait PullRequestProvider: Send + Sync {
    /// The pull requests opened from `branch` of the repo at `root`, newest first. Empty when
    /// the repo has no matching remote or the provider can't see it (private, offline).
    fn for_branch(&self, root: &Path, branch: &str) -> AppResult<Vec<PullRequest>>;
    /// Changes the state of pull request `number`.
    fn act(&self, root: &Path, number: u64, action: PullAction) -> AppResult<()>;
    /// Merges pull request `number`, unless its last commit is no longer `sha`.
    fn merge(&self, root: &Path, number: u64, method: MergeMethod, sha: &str) -> AppResult<()>;
    /// The checks of pull request `number`.
    fn pipeline(&self, root: &Path, number: u64) -> AppResult<Pipeline>;
    /// Runs a job or a run again.
    fn rerun(&self, root: &Path, target: RerunTarget) -> AppResult<()>;
    /// What a pull request from the checked-out `branch` would start from, or why there can't
    /// be one. It only reads this machine.
    fn plan(&self, root: &Path, branch: &str) -> AppResult<PullRequestPlan>;
    /// Opens a pull request from `branch`, which `origin` already has.
    fn create(&self, root: &Path, branch: &str, pull: &NewPullRequest) -> AppResult<()>;
}

/// Opens a pull request from `branch`, pushing it first when `origin` is behind. Nothing is
/// pushed unless the request is valid and can be made.
pub fn open(
    provider: &dyn PullRequestProvider,
    root: &Path,
    branch: &str,
    pull: NewPullRequest,
) -> AppResult<()> {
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
    let title = pull.title.trim();
    let body = pull.body.trim();
    let base = pull.base.trim();
    let problem = if title.is_empty() {
        "Write a title"
    } else if title.chars().count() > MAX_TITLE {
        "The title is too long"
    } else if body.chars().count() > MAX_BODY {
        "The description is too long"
    } else if base.is_empty() {
        "Choose a base branch"
    } else if base == head {
        "The base must be another branch"
    } else {
        return Ok(NewPullRequest {
            title: title.to_string(),
            body: body.to_string(),
            base: base.to_string(),
            draft: pull.draft,
        });
    };
    Err(AppError::InvalidInput(problem.into()))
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
        let path = format!(
            "/repos/{owner}/{repo}/pulls?head={}&state=all&sort=updated&direction=desc&per_page={MAX_LISTED}",
            encode_query(&format!("{owner}:{branch}")),
        );
        let list = github_get(&path)?;
        // Merging takes the token, and each answer is one more request.
        let connected = github::read_token().is_some();
        Ok(list
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| {
                let mut pr = pull_request(item)?;
                if matches!(pr.state.as_str(), "open" | "draft") {
                    pr.checks = item["head"]["sha"]
                        .as_str()
                        .and_then(|sha| pipeline::checks_state(&owner, &repo, sha));
                }
                if connected && pr.state == "open" {
                    pr.merge = read_mergeability(&owner, &repo, pr.number);
                }
                Some(pr)
            })
            .collect())
    }

    fn act(&self, root: &Path, number: u64, action: PullAction) -> AppResult<()> {
        let (owner, repo) = require_repo(root)?;
        let path = format!("/repos/{owner}/{repo}/pulls/{number}");
        let mutation = match action {
            PullAction::Close => {
                return github_write(Verb::Patch, &path, &json!({ "state": "closed" }))
            }
            PullAction::Reopen => {
                return github_write(Verb::Patch, &path, &json!({ "state": "open" }))
            }
            PullAction::Ready => "markPullRequestReadyForReview",
            PullAction::Draft => "convertPullRequestToDraft",
        };
        // Drafts can only be toggled through GraphQL, which knows the PR by its node id.
        let id = github_get(&path)
            .ok()
            .and_then(|v| v["node_id"].as_str().map(String::from))
            .ok_or_else(|| AppError::Network("Can't read that pull request".into()))?;
        let query = format!(
            "mutation($id: ID!) {{ {mutation}(input: {{ pullRequestId: $id }}) {{ clientMutationId }} }}"
        );
        let body = json!({ "query": query, "variables": { "id": id } });
        github_write(Verb::Post, "/graphql", &body)
    }

    fn merge(&self, root: &Path, number: u64, method: MergeMethod, sha: &str) -> AppResult<()> {
        let body = merge_payload(method, sha)?;
        let (owner, repo) = require_repo(root)?;
        let path = format!("/repos/{owner}/{repo}/pulls/{number}/merge");
        github_write(Verb::Put, &path, &body)
    }

    fn pipeline(&self, root: &Path, number: u64) -> AppResult<Pipeline> {
        let (owner, repo) = require_repo(root)?;
        pipeline::fetch(root, &owner, &repo, number)
    }

    fn rerun(&self, root: &Path, target: RerunTarget) -> AppResult<()> {
        let (owner, repo) = require_repo(root)?;
        let tail = match target {
            RerunTarget::Job { id } => format!("jobs/{id}/rerun"),
            RerunTarget::Run { id } => format!("runs/{id}/rerun"),
            RerunTarget::FailedJobs { id } => format!("runs/{id}/rerun-failed-jobs"),
        };
        let path = format!("/repos/{owner}/{repo}/actions/{tail}");
        github_write(Verb::Post, &path, &json!({}))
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

    fn create(&self, root: &Path, branch: &str, pull: &NewPullRequest) -> AppResult<()> {
        let (owner, repo) = require_repo(root)?;
        let path = format!("/repos/{owner}/{repo}/pulls");
        github_write(Verb::Post, &path, &create_payload(branch, pull))
    }
}

/// The `owner/repo` of the folder's `origin`, when it is on github.com.
fn github_repo(root: &Path) -> Option<(String, String)> {
    git::origin_url(root).and_then(|u| parse_github_remote(&u))
}

fn require_repo(root: &Path) -> AppResult<(String, String)> {
    github_repo(root).ok_or_else(|| AppError::InvalidInput("No GitHub remote".into()))
}

#[derive(Clone, Copy)]
enum Verb {
    Post,
    Patch,
    Put,
}

/// A change through the GitHub API. It needs the token; a failure carries GitHub's message.
fn github_write(verb: Verb, path: &str, body: &Value) -> AppResult<()> {
    let token = github::read_token()
        .ok_or_else(|| AppError::Network("Connect GitHub in Settings".into()))?;
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(WRITE_TIMEOUT))
        .http_status_as_error(false)
        .build()
        .into();
    let url = format!("{API}{path}");
    let req = match verb {
        Verb::Post => agent.post(&url),
        Verb::Patch => agent.patch(&url),
        Verb::Put => agent.put(&url),
    };
    let mut resp = req
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header("User-Agent", "tiny-coder")
        .header("Authorization", &format!("Bearer {token}"))
        .send_json(body)
        .map_err(|e| {
            log::warn!("github write failed: {e}");
            AppError::Network("Can't reach GitHub".into())
        })?;
    let status = resp.status();
    let can_write = resp
        .headers()
        .get("x-oauth-scopes")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| {
            s.split(',')
                .any(|s| matches!(s.trim(), "repo" | "public_repo"))
        });
    // A rerun answers with an empty body.
    let answer: Value = resp.body_mut().read_json().unwrap_or_default();
    match write_failure(status.as_u16(), &answer, can_write) {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

/// What went wrong with a write, `None` when it went through.
fn write_failure(status: u16, answer: &Value, can_write: bool) -> Option<AppError> {
    let first = &answer["errors"][0];
    let detail = first["message"].as_str();
    let succeeded = (200..300).contains(&status);
    if succeeded && detail.is_none() {
        return None;
    }
    // GraphQL reports its errors with a 200.
    let refused = succeeded || matches!(status, 401 | 403 | 404);
    // A rejected field comes without a message of its own.
    let field = match (first["field"].as_str(), first["code"].as_str()) {
        (Some("base"), Some("invalid")) => Some("The base branch isn't on GitHub"),
        (Some("head"), Some("invalid")) => Some("The branch isn't on GitHub. Push it first"),
        _ => None,
    };
    let message = if refused && !can_write {
        "Reconnect GitHub in Settings to allow this"
    } else {
        detail
            .or(field)
            .or_else(|| answer["message"].as_str())
            .unwrap_or("GitHub refused the change")
    };
    Some(AppError::Network(message.to_string()))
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
    let detail = github_get(&format!("/repos/{owner}/{repo}/pulls/{number}")).ok()?;
    let mut merge = mergeability(&detail)?;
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

/// `owner/repo` of a github.com remote: `https://github.com/o/r(.git)`, `git@github.com:o/r(.git)`
/// or `ssh://git@github.com/o/r(.git)`.
fn parse_github_remote(url: &str) -> Option<(String, String)> {
    let url = url.trim();
    let path = [
        "https://github.com/",
        "http://github.com/",
        "git@github.com:",
        "ssh://git@github.com/",
    ]
    .iter()
    .find_map(|prefix| url.strip_prefix(prefix))?;
    let mut parts = path.trim_end_matches('/').split('/');
    let owner = parts.next()?;
    let repo = parts.next()?;
    let repo = repo.strip_suffix(".git").unwrap_or(repo);
    if parts.next().is_some() || !valid_name(owner) || !valid_name(repo) {
        return None;
    }
    Some((owner.to_string(), repo.to_string()))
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
        fn act(&self, _: &Path, _: u64, _: PullAction) -> AppResult<()> {
            unimplemented!()
        }
        fn merge(&self, _: &Path, _: u64, _: MergeMethod, _: &str) -> AppResult<()> {
            unimplemented!()
        }
        fn pipeline(&self, _: &Path, _: u64) -> AppResult<Pipeline> {
            unimplemented!()
        }
        fn rerun(&self, _: &Path, _: RerunTarget) -> AppResult<()> {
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
        fn create(&self, root: &Path, branch: &str, pull: &NewPullRequest) -> AppResult<()> {
            let pushed = !git::branch_facts(root, branch)?.needs_push;
            let mut created = self.created.lock().expect("lock");
            created.push((pull.title.clone(), pushed));
            Ok(())
        }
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
    fn a_refused_write_says_what_github_said() {
        let failure = |status, answer: Value, can_write| {
            write_failure(status, &answer, can_write).map(|e| e.to_string())
        };
        let some = |s: &str| Some(s.to_string());
        let reconnect = some("Reconnect GitHub in Settings to allow this");
        assert_eq!(failure(201, json!({ "number": 1 }), true), None);
        assert_eq!(failure(404, json!({ "message": "Not Found" }), false), reconnect);
        // GraphQL reports its errors with a 200.
        let graphql = json!({ "errors": [{ "message": "Nope" }] });
        assert_eq!(failure(200, graphql.clone(), false), reconnect);
        assert_eq!(failure(200, graphql, true), some("Nope"));
        let exists = json!({
            "message": "Validation Failed",
            "errors": [{ "message": "A pull request already exists for o:feat/x." }],
        });
        assert_eq!(
            failure(422, exists, false),
            some("A pull request already exists for o:feat/x.")
        );
        let field = |name: &str| {
            json!({ "message": "Validation Failed", "errors": [{ "field": name, "code": "invalid" }] })
        };
        assert_eq!(
            failure(422, field("base"), true),
            some("The base branch isn't on GitHub")
        );
        assert_eq!(
            failure(422, field("head"), true),
            some("The branch isn't on GitHub. Push it first")
        );
        assert_eq!(failure(500, json!(null), true), some("GitHub refused the change"));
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
