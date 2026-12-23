//! What was written on a GitLab merge request: its discussions, as the app's conversation. A
//! discussion on a line carries the diff it was written on; approvals, which GitLab only tells
//! in its activity notes, show as reviews. Plain Rust, no Tauri types.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::error::AppResult;
use crate::models::{
    CommentedCode, Conversation, ConversationItem, MessageCount, PullMessage, ReviewState,
};
use crate::services::conversation::{check_body, check_id};
use crate::services::git;
use crate::services::gitlab::encode;
use crate::services::gitlab_pulls::Project;

/// Most items `Client::get_all` reads.
const MAX_READ: usize = 1000;

fn discussions(project: &Project, number: u64) -> AppResult<Vec<Value>> {
    project
        .client
        .get_all(&project.mr_api(number, "/discussions"), &[])
}

/// Everything written on merge request `number`. `prefix` is where the project's folder sits in
/// the repository, empty at its root.
pub(crate) fn fetch(project: &Project, number: u64, prefix: &str) -> AppResult<Conversation> {
    let request = project.request(number)?;
    let discussions = discussions(project, number)?;
    let head = request["diff_refs"]["head_sha"]
        .as_str()
        .or_else(|| request["sha"].as_str());
    let opener = request["author"]["username"].as_str();
    let url = project
        .own_url(&request["web_url"])
        .unwrap_or_else(|| project.web(&format!("/-/merge_requests/{number}")));

    let has_code = discussions
        .iter()
        .any(|d| d["notes"][0]["position"].is_object());
    let current = has_code
        .then(|| {
            project
                .client
                .get_all(&project.mr_api(number, "/diffs"), &[])
                .unwrap_or_default()
        })
        .unwrap_or_default();
    // Threads on an older version of the code need the diff as it was then.
    let mut older: HashMap<(String, String), Vec<Value>> = HashMap::new();
    let code = |position: &Value| {
        let at = position["head_sha"].as_str();
        let outdated = at.is_some() && at != head;
        let diffs = match (outdated, position["base_sha"].as_str(), at) {
            (true, Some(from), Some(to)) => older
                .entry((from.to_string(), to.to_string()))
                .or_insert_with(|| compare(project, from, to)),
            _ => &current,
        };
        Some(commented(position, diffs, outdated, prefix))
    };
    let items = parse(&discussions, opener, &url, code);
    Ok(Conversation {
        items,
        truncated: discussions.len() >= MAX_READ,
    })
}

/// How many messages a merge request has, as `fetch` would show them.
pub(crate) fn count(project: &Project, number: u64) -> AppResult<MessageCount> {
    let items = parse(&discussions(project, number)?, None, "", |_| None);
    let total = items.iter().map(|item| item.messages.len()).sum::<usize>();
    let unresolved = items.iter().filter(|i| i.resolvable && !i.resolved).count();
    Ok(MessageCount {
        total: u32::try_from(total).unwrap_or(u32::MAX),
        unresolved: u32::try_from(unresolved).unwrap_or(u32::MAX),
    })
}

/// A reply in discussion `thread`, else a comment of its own.
pub(crate) fn comment(
    project: &Project,
    number: u64,
    body: &str,
    thread: Option<&str>,
) -> AppResult<()> {
    let body = json!({ "body": check_body(body)? });
    let tail = match thread {
        Some(thread) => format!("/discussions/{}/notes", encode(check_id(thread)?)),
        None => "/notes".to_string(),
    };
    project
        .client
        .post(&project.mr_api(number, &tail), &body)
        .map(|_| ())
}

pub(crate) fn resolve(
    project: &Project,
    number: u64,
    thread: &str,
    resolved: bool,
) -> AppResult<()> {
    let tail = format!("/discussions/{}", encode(check_id(thread)?));
    project
        .client
        .put(
            &project.mr_api(number, &tail),
            &json!({ "resolved": resolved }),
        )
        .map(|_| ())
}

/// The file diffs between two commits, empty when GitLab can't compare them any more.
fn compare(project: &Project, from: &str, to: &str) -> Vec<Value> {
    let answer = project.client.get(
        &project.api("/repository/compare"),
        &[("from", from), ("to", to), ("straight", "true")],
    );
    answer
        .ok()
        .and_then(|mut answer| match answer["diffs"].take() {
            Value::Array(diffs) => Some(diffs),
            _ => None,
        })
        .unwrap_or_default()
}

/// `code` reads the place a discussion is on, from its note's `position`.
fn parse(
    discussions: &[Value],
    opener: Option<&str>,
    url: &str,
    mut code: impl FnMut(&Value) -> Option<CommentedCode>,
) -> Vec<ConversationItem> {
    let mut items: Vec<ConversationItem> = discussions
        .iter()
        .filter_map(|discussion| {
            let id = discussion["id"].as_str()?.to_string();
            let notes = discussion["notes"].as_array()?;
            let first = notes.first()?;
            if first["system"] == true {
                let verdict = verdict(first["body"].as_str()?)?;
                let mut said = message(first, opener, url)?;
                said.body = String::new();
                return Some(ConversationItem {
                    id,
                    verdict: Some(verdict),
                    code: None,
                    resolved: false,
                    can_resolve: false,
                    replies: false,
                    resolvable: false,
                    messages: vec![said],
                });
            }
            let written = || notes.iter().filter(|note| note["system"] != true);
            let messages: Vec<PullMessage> = written()
                .filter_map(|note| message(note, opener, url))
                .collect();
            if messages.is_empty() {
                return None;
            }
            let mut resolvable = written()
                .filter(|note| note["resolvable"] == true)
                .peekable();
            let can_resolve = resolvable.peek().is_some();
            let resolved = can_resolve && resolvable.all(|note| note["resolved"] == true);
            let position = &first["position"];
            Some(ConversationItem {
                id,
                verdict: None,
                code: position.is_object().then(|| code(position)).flatten(),
                resolved,
                can_resolve,
                replies: true,
                resolvable: can_resolve,
                messages,
            })
        })
        .collect();
    // One server writes every date the same way, so they sort as text.
    items.sort_by(|a, b| a.messages[0].created_at.cmp(&b.messages[0].created_at));
    items
}

/// What an activity note says about a review; `None` for every other activity.
fn verdict(body: &str) -> Option<ReviewState> {
    match body.trim() {
        "approved this merge request" => Some(ReviewState::Approved),
        "requested changes" => Some(ReviewState::ChangesRequested),
        _ => None,
    }
}

fn message(note: &Value, opener: Option<&str>, url: &str) -> Option<PullMessage> {
    let id = note["id"].as_u64()?;
    let author = note["author"]["username"].as_str().unwrap_or("ghost");
    // Access tokens write as users named like `project_1_bot_2`.
    let bot = note["author"]["bot"] == true
        || (author.starts_with("project_") || author.starts_with("group_"))
            && author.contains("_bot");
    let text = |key: &str| note[key].as_str().unwrap_or_default();
    let second = |key: &str| text(key).get(..19);
    Some(PullMessage {
        id: id.to_string(),
        author: author.to_string(),
        avatar: None,
        role: None,
        bot,
        by_author: opener == Some(author),
        created_at: text("created_at").to_string(),
        // Resolving also touches `updated_at`.
        edited: note["resolved"] != true && second("updated_at") != second("created_at"),
        body: text("body").replace("\r\n", "\n"),
        url: format!("{url}#note_{id}"),
    })
}

/// The code a note's `position` points at, with its lines cut from `diffs`.
fn commented(position: &Value, diffs: &[Value], outdated: bool, prefix: &str) -> CommentedCode {
    let line = |v: &Value| v.as_u64().and_then(|n| u32::try_from(n).ok());
    let removed = position["new_line"].is_null() && !position["old_line"].is_null();
    let (side, path_key) = if removed {
        ("old_line", "old_path")
    } else {
        ("new_line", "new_path")
    };
    let path = position[path_key]
        .as_str()
        .or_else(|| position["new_path"].as_str())
        .unwrap_or_default()
        .to_string();
    let end = line(&position[side]).filter(|_| position["position_type"] == "text");
    // Removed and added lines are numbered apart: across both, the first says nothing.
    let first = &position["line_range"]["start"];
    let start = line(&first[side]).filter(|_| !removed || first["new_line"].is_null());
    let lines = end
        .and_then(|end| {
            let file = diffs.iter().find(|d| d[path_key].as_str() == Some(&path))?;
            Some(git::lines_up_to(file["diff"].as_str()?, end, removed))
        })
        .unwrap_or_default();
    CommentedCode {
        local_path: path.strip_prefix(prefix).map(String::from),
        start_line: end.map(|end| start.filter(|start| *start <= end).unwrap_or(end)),
        end_line: end,
        removed,
        outdated,
        lines,
        path,
    }
}
