//! Signed-in calls to the GitHub API: REST changes and GraphQL. They need the token, and a
//! failure carries GitHub's own message. Plain Rust, no Tauri types.

use std::time::Duration;

use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::services::github;

const API: &str = "https://api.github.com";
const TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verb {
    Post,
    Patch,
    Put,
    Delete,
}

/// Changes something through the REST API and returns GitHub's answer, null when it is empty.
pub fn send(verb: Verb, path: &str, body: &Value) -> AppResult<Value> {
    let token = github::read_token()
        .ok_or_else(|| AppError::Network("Connect GitHub in Settings".into()))?;
    let agent = agent();
    let url = format!("{API}{path}");
    let req = match verb {
        Verb::Post => agent.post(&url),
        Verb::Patch => agent.patch(&url),
        Verb::Put => agent.put(&url),
        // Taking a reviewer or an assignee off names them in the body.
        Verb::Delete => agent.delete(&url).force_send_body(),
    };
    let mut resp = req
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header("User-Agent", "tiny-coder")
        .header("Authorization", &format!("Bearer {token}"))
        .send_json(body)
        .map_err(|e| {
            log::warn!("github request failed: {e}");
            AppError::Network("Can't reach GitHub".into())
        })?;
    let status = resp.status();
    let scopes = resp.headers().get("x-oauth-scopes");
    let can_write = can_write(scopes.and_then(|v| v.to_str().ok()));
    let answer = resp
        .body_mut()
        .read_to_string()
        .ok()
        .and_then(|text| parse_answer(&text));
    if let Some(error) = failure(
        status.as_u16(),
        answer.as_ref().unwrap_or(&Value::Null),
        can_write,
    ) {
        return Err(error);
    }
    answer.ok_or_else(|| {
        AppError::Network("GitHub's answer was cut off. Refresh to see what changed".into())
    })
}

/// Follows no redirect: a change sent again to where one points would arrive as a read, and
/// look as if it went through.
fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(TIMEOUT))
        .http_status_as_error(false)
        .max_redirects(0)
        .build()
        .into()
}

/// GitHub's answer, null when it is empty (a rerun's is) and `None` when it can't be read.
fn parse_answer(text: &str) -> Option<Value> {
    if text.trim().is_empty() {
        return Some(Value::Null);
    }
    serde_json::from_str(text).ok()
}

/// Whether the token's scopes let it change a repository. Tokens without any listed are of the
/// kind that doesn't have them, so nothing can be told from that.
fn can_write(scopes: Option<&str>) -> bool {
    let Some(scopes) = scopes else {
        return true;
    };
    scopes
        .split(',')
        .any(|s| matches!(s.trim(), "repo" | "public_repo"))
}

/// Runs a GraphQL query or mutation and returns its `data`.
pub fn graphql(query: &str, variables: Value) -> AppResult<Value> {
    let body = json!({ "query": query, "variables": variables });
    let mut answer = send(Verb::Post, "/graphql", &body)?;
    Ok(answer["data"].take())
}

/// What went wrong with a request, `None` when it went through.
fn failure(status: u16, answer: &Value, can_write: bool) -> Option<AppError> {
    let first = &answer["errors"][0];
    let detail = first["message"].as_str();
    let succeeded = (200..300).contains(&status);
    if succeeded && detail.is_none() {
        return None;
    }
    // GraphQL reports its errors with a 200, and says which are about access.
    let refused = matches!(status, 403 | 404)
        || matches!(
            first["type"].as_str(),
            Some("FORBIDDEN" | "INSUFFICIENT_SCOPES")
        );
    // A rejected field comes without a message of its own.
    let field = match (first["field"].as_str(), first["code"].as_str()) {
        (Some("base"), Some("invalid")) => Some("The base branch isn't on GitHub"),
        (Some("head"), Some("invalid")) => Some("The branch isn't on GitHub. Push it first"),
        _ => None,
    };
    let message = if status == 401 || (refused && !can_write) {
        "Reconnect GitHub in Settings to allow this"
    } else if (300..400).contains(&status) {
        "The repository moved. Update its origin remote"
    } else {
        detail
            .or(field)
            .or_else(|| answer["message"].as_str())
            .unwrap_or("GitHub refused the change")
    };
    Some(AppError::Network(message.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_request_says_what_github_said() {
        let failed = |status, answer: Value, can_write| {
            failure(status, &answer, can_write).map(|e| e.to_string())
        };
        let some = |s: &str| Some(s.to_string());
        let reconnect = some("Reconnect GitHub in Settings to allow this");
        assert_eq!(failed(201, json!({ "number": 1 }), true), None);
        assert_eq!(failed(204, json!(null), true), None);
        assert_eq!(failed(404, json!({ "message": "Not Found" }), false), reconnect);
        // A token GitHub no longer takes, whatever it could do.
        assert_eq!(failed(401, json!({ "message": "Bad credentials" }), true), reconnect);
        // GraphQL reports its errors with a 200. Only one about access asks to reconnect.
        let graphql = |kind: &str| json!({ "errors": [{ "message": "Nope", "type": kind }] });
        assert_eq!(failed(200, graphql("FORBIDDEN"), false), reconnect);
        assert_eq!(failed(200, graphql("INSUFFICIENT_SCOPES"), false), reconnect);
        assert_eq!(failed(200, graphql("NOT_FOUND"), false), some("Nope"));
        assert_eq!(failed(200, graphql("FORBIDDEN"), true), some("Nope"));
        // Followed, a change sent to a renamed repository would turn into a read.
        assert_eq!(
            failed(301, json!({ "message": "Moved Permanently" }), true),
            some("The repository moved. Update its origin remote")
        );
        let exists = json!({
            "message": "Validation Failed",
            "errors": [{ "message": "A pull request already exists for o:feat/x." }],
        });
        assert_eq!(
            failed(422, exists, false),
            some("A pull request already exists for o:feat/x.")
        );
        let field = |name: &str| {
            json!({ "message": "Validation Failed", "errors": [{ "field": name, "code": "invalid" }] })
        };
        assert_eq!(
            failed(422, field("base"), true),
            some("The base branch isn't on GitHub")
        );
        assert_eq!(
            failed(422, field("head"), true),
            some("The branch isn't on GitHub. Push it first")
        );
        assert_eq!(failed(500, json!(null), true), some("GitHub refused the change"));
    }

    #[test]
    fn a_change_is_not_sent_on_to_where_a_redirect_points() {
        use std::io::{Read, Write};

        let server = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let url = format!("http://{}/", server.local_addr().expect("address"));
        let answer = std::thread::spawn(move || {
            let (mut client, _) = server.accept().expect("a request");
            let _ = client.read(&mut [0; 4096]);
            client
                .write_all(b"HTTP/1.1 301 Moved\r\nLocation: /elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .expect("answered");
        });
        let status = agent().post(&url).send("{}").expect("an answer").status();
        answer.join().expect("one request");
        assert_eq!(status.as_u16(), 301);
    }

    #[test]
    fn an_answer_that_breaks_off_is_not_an_empty_one() {
        assert_eq!(parse_answer(""), Some(Value::Null));
        assert_eq!(parse_answer("{\"id\":1}"), Some(json!({ "id": 1 })));
        assert_eq!(parse_answer("{\"id\":"), None);
    }

    #[test]
    fn a_token_is_only_said_to_lack_access_when_github_lists_its_scopes() {
        assert!(can_write(Some("read:user, repo")));
        assert!(can_write(Some("public_repo")));
        assert!(!can_write(Some("read:user")));
        assert!(!can_write(Some("")));
        // Fine-grained tokens have none to list.
        assert!(can_write(None));
    }
}
