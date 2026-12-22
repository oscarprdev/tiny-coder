//! The pull requests of a branch, their checks and what can be done to them.
//! `PullRequestProvider` is the strategy interface; the app injects one implementation at
//! startup (`GithubPullRequests`). Plain Rust, no Tauri types.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::models::{Pipeline, PullAction, PullRequest, RerunTarget};
use crate::services::link_info::{github_get, valid_name};
use crate::services::{git, github, pipeline};

/// Most pull requests the overview lists for one branch.
const MAX_LISTED: usize = 5;
const API: &str = "https://api.github.com";
const WRITE_TIMEOUT: Duration = Duration::from_secs(15);

pub trait PullRequestProvider: Send + Sync {
    /// The pull requests opened from `branch` of the repo at `root`, newest first. Empty when
    /// the repo has no matching remote or the provider can't see it (private, offline).
    fn for_branch(&self, root: &Path, branch: &str) -> AppResult<Vec<PullRequest>>;
    /// Changes the state of pull request `number`.
    fn act(&self, root: &Path, number: u64, action: PullAction) -> AppResult<()>;
    /// The checks of pull request `number`.
    fn pipeline(&self, root: &Path, number: u64) -> AppResult<Pipeline>;
    /// Runs a job or a run again.
    fn rerun(&self, root: &Path, target: RerunTarget) -> AppResult<()>;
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
    // GraphQL reports its errors with a 200.
    let graphql = answer["errors"][0]["message"].as_str();
    if status.is_success() && graphql.is_none() {
        return Ok(());
    }
    let refused = matches!(status.as_u16(), 401 | 403 | 404) || graphql.is_some();
    let message = if refused && !can_write {
        "Reconnect GitHub in Settings to allow this".to_string()
    } else {
        graphql
            .or_else(|| answer["message"].as_str())
            .unwrap_or("GitHub refused the change")
            .to_string()
    };
    Err(AppError::Network(message))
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
    })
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
    use super::*;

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
    fn encodes_branch_names_for_a_query() {
        assert_eq!(encode_query("o:feat/a b&c#1"), "o:feat/a%20b%26c%231");
    }
}
