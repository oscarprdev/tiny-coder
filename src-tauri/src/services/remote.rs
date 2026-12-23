//! Where a repository's `origin` lives, whatever the host, and which forge that is. Plain Rust, no
//! Tauri types.

use std::path::Path;

use crate::models::Forge;
use crate::services::git;
use crate::services::link_info::valid_name;

/// The host and project of a remote. A URL's username and password are never kept.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Remote {
    /// Lowercase, with the port an https address names.
    pub host: String,
    /// `owner/repo`, or `group/subgroup/project`.
    pub path: String,
    /// Reached over ssh, whose port says nothing about the web's.
    pub ssh: bool,
}

/// `https://host/path(.git)`, `ssh://git@host:22/path(.git)` or `git@host:path(.git)`.
pub fn parse(url: &str) -> Option<Remote> {
    let url = url.trim();
    let (authority, path, ssh) = match url.split_once("://") {
        Some((scheme, rest)) => {
            let ssh = match scheme {
                "https" | "http" => false,
                "ssh" | "git+ssh" => true,
                _ => return None,
            };
            let (authority, path) = rest.split_once('/')?;
            (authority, path, ssh)
        }
        None => {
            let (authority, path) = url.split_once(':')?;
            if authority.contains('/') {
                return None;
            }
            (authority, path, true)
        }
    };
    let host = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host)
        .to_ascii_lowercase();
    let (name, port) = match host.split_once(':') {
        Some((name, port)) => (name, Some(port)),
        None => (host.as_str(), None),
    };
    // The names ssh is reached by on the https port.
    let name = match name {
        "altssh.gitlab.com" => "gitlab.com",
        "ssh.github.com" => "github.com",
        name => name,
    };
    let host = match port {
        Some(port) if !ssh && port != "443" && port != "80" => format!("{name}:{port}"),
        _ => name.to_string(),
    };
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let parts: Vec<&str> = path.split('/').collect();
    if name.is_empty() || parts.len() < 2 || !parts.iter().all(|part| valid_name(part)) {
        return None;
    }
    Some(Remote {
        host,
        path: path.to_string(),
        ssh,
    })
}

/// Whether `remote` is on the `connected` host. Over ssh the web port can't be told.
pub fn is_on(remote: &Remote, connected: &str) -> bool {
    connected.eq_ignore_ascii_case(&remote.host)
        || remote.ssh
            && connected
                .split(':')
                .next()
                .is_some_and(|name| name.eq_ignore_ascii_case(&remote.host))
}

/// github.com, gitlab.com or the connected GitLab; `None` for anything else.
pub fn forge_of(remote: &Remote, gitlab: Option<&str>) -> Option<Forge> {
    if remote.host == "github.com" {
        Some(Forge::Github)
    } else if remote.host == "gitlab.com" || gitlab.is_some_and(|host| is_on(remote, host)) {
        Some(Forge::Gitlab)
    } else {
        None
    }
}

/// The `origin` of the repo at `root`.
pub fn read(root: &Path) -> Option<Remote> {
    git::origin_url(root).and_then(|url| parse(&url))
}

/// The forge of the folder's `origin`, given the connected GitLab host.
pub fn forge(root: &Path, gitlab: Option<&str>) -> Option<Forge> {
    read(root).and_then(|remote| forge_of(&remote, gitlab))
}
