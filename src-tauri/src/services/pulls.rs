//! The pull requests of a branch. `PullRequestProvider` is the strategy interface; the app
//! injects one implementation at startup (`GithubPullRequests`). Plain Rust, no Tauri types.

use std::path::Path;
use std::sync::Arc;

use crate::error::AppResult;
use crate::models::PullRequest;
use crate::services::git;
use crate::services::link_info::{github_get, valid_name};

/// Most pull requests the overview lists for one branch.
const MAX_LISTED: usize = 5;

pub trait PullRequestProvider: Send + Sync {
    /// The pull requests opened from `branch` of the repo at `root`, newest first. Empty when
    /// the repo has no matching remote or the provider can't see it (private, offline).
    fn for_branch(&self, root: &Path, branch: &str) -> AppResult<Vec<PullRequest>>;
}

/// Managed state holding the injected provider.
pub struct Pulls(pub Arc<dyn PullRequestProvider>);

/// Finds pull requests on github.com through the public API, signed in when the user
/// connected GitHub. The repo comes from the `origin` remote.
pub struct GithubPullRequests;

impl PullRequestProvider for GithubPullRequests {
    fn for_branch(&self, root: &Path, branch: &str) -> AppResult<Vec<PullRequest>> {
        let Some((owner, repo)) = git::origin_url(root).and_then(|u| parse_github_remote(&u))
        else {
            return Ok(Vec::new());
        };
        let path = format!(
            "/repos/{owner}/{repo}/pulls?head={}&state=all&sort=updated&direction=desc&per_page={MAX_LISTED}",
            encode_query(&format!("{owner}:{branch}")),
        );
        let list = github_get(&path)?;
        Ok(list
            .as_array()
            .map(|items| items.iter().filter_map(pull_request).collect())
            .unwrap_or_default())
    }
}

fn pull_request(v: &serde_json::Value) -> Option<PullRequest> {
    let state = if v["merged_at"].is_string() {
        "merged"
    } else if v["draft"].as_bool() == Some(true) {
        "draft"
    } else {
        v["state"].as_str().unwrap_or("open")
    };
    Some(PullRequest {
        number: v["number"].as_u64()?,
        title: v["title"].as_str()?.trim().to_string(),
        url: v["html_url"].as_str()?.to_string(),
        state: state.to_string(),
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
    fn encodes_branch_names_for_a_query() {
        assert_eq!(encode_query("o:feat/a b&c#1"), "o:feat/a%20b%26c%231");
    }
}
