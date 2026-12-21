//! What a link points at, for the hover card in the chat. `LinkInfoProvider` is the
//! strategy interface; the app injects one implementation at startup (`GithubLinkInfo`).
//! Plain Rust, no Tauri types.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::models::{LinkInfo, LinkKind};
use crate::services::github;

const API: &str = "https://api.github.com";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(8);
const DESCRIPTION_MAX: usize = 400;

/// Whether the app may open this URL in the browser: plain http(s), no whitespace or
/// control characters, a sane length.
pub fn is_openable_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://"))
        && url.len() <= 2048
        && url.chars().all(|c| !c.is_control() && !c.is_whitespace())
}

pub trait LinkInfoProvider: Send + Sync {
    /// Details for the URL. `Ok(None)` when this provider does not handle it; it then
    /// makes no request. Network and API failures are errors.
    fn info(&self, url: &str) -> AppResult<Option<LinkInfo>>;
}

/// Managed state holding the injected provider.
pub struct Links(pub Arc<dyn LinkInfoProvider>);

/// Reads github.com pull requests, issues, commits and repositories through the public
/// API, signed in when the user connected GitHub. Answers are kept for the session.
#[derive(Default)]
pub struct GithubLinkInfo {
    cache: Mutex<HashMap<String, LinkInfo>>,
}

impl LinkInfoProvider for GithubLinkInfo {
    fn info(&self, url: &str) -> AppResult<Option<LinkInfo>> {
        let Some(target) = parse_github_url(url) else {
            return Ok(None);
        };
        let key = target.key();
        if let Some(hit) = self.lock()?.get(&key) {
            return Ok(Some(hit.clone()));
        }
        let info = fetch(&target)?;
        self.lock()?.insert(key, info.clone());
        Ok(Some(info))
    }
}

impl GithubLinkInfo {
    fn lock(&self) -> AppResult<std::sync::MutexGuard<'_, HashMap<String, LinkInfo>>> {
        self.cache
            .lock()
            .map_err(|_| AppError::internal("link cache poisoned"))
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Target {
    Repo,
    Pull(u64),
    Issue(u64),
    Commit(String),
}

#[derive(Debug, PartialEq, Eq)]
struct GithubRef {
    owner: String,
    repo: String,
    target: Target,
}

impl GithubRef {
    fn key(&self) -> String {
        format!("{}/{}/{:?}", self.owner, self.repo, self.target)
    }
}

pub(crate) fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && name != "."
        && name != ".."
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

fn is_sha(s: &str) -> bool {
    (7..=40).contains(&s.len()) && s.chars().all(|c| c.is_ascii_hexdigit())
}

/// Accepts only `https://github.com/<owner>/<repo>[/pull/N | /issues/N | /commit/<sha>]`.
fn parse_github_url(url: &str) -> Option<GithubRef> {
    let rest = url.strip_prefix("https://")?;
    let (host, path) = rest.split_once('/')?;
    if !host.eq_ignore_ascii_case("github.com") && !host.eq_ignore_ascii_case("www.github.com") {
        return None;
    }
    let path = path.split(['?', '#']).next()?;
    let mut parts = path.split('/').filter(|s| !s.is_empty());
    let owner = parts.next()?;
    let repo = parts.next()?;
    if !valid_name(owner) || !valid_name(repo) {
        return None;
    }
    let target = match (parts.next(), parts.next()) {
        (None, _) => Target::Repo,
        (Some("pull"), Some(n)) => Target::Pull(n.parse().ok()?),
        (Some("issues"), Some(n)) => Target::Issue(n.parse().ok()?),
        (Some("commit"), Some(sha)) if is_sha(sha) => Target::Commit(sha.to_ascii_lowercase()),
        _ => return None,
    };
    Some(GithubRef {
        owner: owner.to_string(),
        repo: repo.to_string(),
        target,
    })
}

/// A GET on the GitHub API, signed in when the user connected GitHub.
pub(crate) fn github_get(path: &str) -> AppResult<Value> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(REQUEST_TIMEOUT))
        .build()
        .into();
    let mut req = agent
        .get(&format!("{API}{path}"))
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header("User-Agent", "tiny-coder");
    if let Some(token) = github::read_token() {
        req = req.header("Authorization", &format!("Bearer {token}"));
    }
    let mut resp = req.call().map_err(network_error)?;
    resp.body_mut().read_json().map_err(network_error)
}

fn network_error(e: ureq::Error) -> AppError {
    log::info!("link lookup failed: {e}");
    AppError::Network("Can't read that link".into())
}

fn text(v: &Value, pointer: &str) -> Option<String> {
    v.pointer(pointer)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

fn number(v: &Value, pointer: &str) -> Option<u64> {
    v.pointer(pointer).and_then(Value::as_u64)
}

fn clip(s: String) -> String {
    if s.chars().count() <= DESCRIPTION_MAX {
        return s;
    }
    let mut short: String = s.chars().take(DESCRIPTION_MAX).collect();
    short.push('…');
    short
}

fn blank(kind: LinkKind, repo: String) -> LinkInfo {
    LinkInfo {
        kind,
        repo,
        number: None,
        sha: None,
        title: String::new(),
        description: None,
        state: None,
        author: None,
        updated_at: None,
        head: None,
        base: None,
        additions: None,
        deletions: None,
        changed_files: None,
    }
}

fn fetch(r: &GithubRef) -> AppResult<LinkInfo> {
    let repo = format!("{}/{}", r.owner, r.repo);
    let base = format!("/repos/{repo}");
    match &r.target {
        Target::Pull(n) => {
            let v = github_get(&format!("{base}/pulls/{n}"))?;
            let state = if v["merged"].as_bool() == Some(true) {
                "merged".to_string()
            } else if v["draft"].as_bool() == Some(true) {
                "draft".to_string()
            } else {
                text(&v, "/state").unwrap_or_else(|| "open".into())
            };
            Ok(LinkInfo {
                number: Some(*n),
                title: text(&v, "/title").unwrap_or_default(),
                description: text(&v, "/body").map(clip),
                state: Some(state),
                author: text(&v, "/user/login"),
                updated_at: text(&v, "/updated_at"),
                head: text(&v, "/head/ref"),
                base: text(&v, "/base/ref"),
                additions: number(&v, "/additions"),
                deletions: number(&v, "/deletions"),
                changed_files: number(&v, "/changed_files"),
                ..blank(LinkKind::Pull, repo)
            })
        }
        Target::Issue(n) => {
            let v = github_get(&format!("{base}/issues/{n}"))?;
            Ok(LinkInfo {
                number: Some(*n),
                title: text(&v, "/title").unwrap_or_default(),
                description: text(&v, "/body").map(clip),
                state: text(&v, "/state"),
                author: text(&v, "/user/login"),
                updated_at: text(&v, "/updated_at"),
                ..blank(LinkKind::Issue, repo)
            })
        }
        Target::Commit(sha) => {
            let v = github_get(&format!("{base}/commits/{sha}"))?;
            let message = text(&v, "/commit/message").unwrap_or_default();
            let (title, body) = match message.split_once('\n') {
                Some((first, rest)) => (first.trim().to_string(), Some(rest.trim().to_string())),
                None => (message, None),
            };
            Ok(LinkInfo {
                sha: Some(sha.chars().take(7).collect()),
                title,
                description: body.filter(|b| !b.is_empty()).map(clip),
                author: text(&v, "/author/login").or_else(|| text(&v, "/commit/author/name")),
                updated_at: text(&v, "/commit/author/date"),
                additions: number(&v, "/stats/additions"),
                deletions: number(&v, "/stats/deletions"),
                changed_files: v["files"].as_array().map(|f| f.len() as u64),
                ..blank(LinkKind::Commit, repo)
            })
        }
        Target::Repo => {
            let v = github_get(&base)?;
            Ok(LinkInfo {
                title: text(&v, "/full_name").unwrap_or(repo.clone()),
                description: text(&v, "/description").map(clip),
                author: text(&v, "/owner/login"),
                updated_at: text(&v, "/pushed_at").or_else(|| text(&v, "/updated_at")),
                ..blank(LinkKind::Repo, repo)
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_only_plain_web_urls() {
        assert!(is_openable_url("https://example.com/a?b=1"));
        assert!(is_openable_url("HTTP://example.com"));
        assert!(!is_openable_url("file:///etc/passwd"));
        assert!(!is_openable_url("javascript:alert(1)"));
        assert!(!is_openable_url("https://example.com/a b"));
    }

    #[test]
    fn parses_the_github_shapes_and_nothing_else() {
        let pull =
            parse_github_url("https://github.com/oscarprdev/tiny-coder/pull/5?x=1#top").unwrap();
        assert_eq!(pull.target, Target::Pull(5));
        assert_eq!(
            parse_github_url("https://github.com/a/b").unwrap().target,
            Target::Repo
        );
        assert!(parse_github_url("https://github.com.evil.com/a/b").is_none());
        assert!(parse_github_url("https://github.com@evil.com/a/b").is_none());
        assert!(parse_github_url("http://github.com/a/b").is_none());
        assert!(parse_github_url("https://github.com/a/b/tree/main").is_none());
        assert!(parse_github_url("https://github.com/a/../pull/1").is_none());
    }
}
