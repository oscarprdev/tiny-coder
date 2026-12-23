//! What was written on a GitHub pull request: comments, review summaries and the threads on its
//! code. Read and answered through GraphQL, the only API that knows threads and whether they are
//! resolved. Plain Rust, no Tauri types.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::models::{
    AuthorRole, CommentedCode, Conversation, ConversationItem, MessageCount, PullMessage, ReviewState,
};
use crate::services::git;
use crate::services::github_api::{graphql, send, Verb};

/// GitHub's own limit, in characters.
pub const MAX_BODY: usize = 65_536;

const CONVERSATION: &str = "
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      author { login }
      comments(last: 100) { totalCount nodes { ...text url } }
      reviews(last: 100) { totalCount nodes { ...text url state submittedAt } }
      reviewThreads(last: 100) {
        totalCount
        nodes {
          id isResolved isOutdated viewerCanResolve viewerCanUnresolve
          path line startLine originalLine originalStartLine diffSide startDiffSide subjectType
          code: comments(first: 1) { nodes { diffHunk } }
          comments(first: 100) { totalCount nodes { ...text url state } }
        }
      }
    }
  }
}
fragment text on Comment {
  id author { __typename login avatarUrl(size: 48) } authorAssociation body createdAt lastEditedAt
}";

const COUNTS: &str = "
query($owner: String!, $repo: String!, $branch: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequests(headRefName: $branch, first: 10, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        number
        comments { totalCount }
        reviews(last: 100) { nodes { body state } }
        reviewThreads(last: 100) {
          nodes { isResolved comments(last: 20) { totalCount nodes { state } } }
        }
      }
    }
  }
}";

const REPLY: &str = "
mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) {
    comment { id state }
  }
}";

const RESOLVE: &str = "
mutation($thread: ID!) {
  resolveReviewThread(input: { threadId: $thread }) { thread { id } }
}";

const UNRESOLVE: &str = "
mutation($thread: ID!) {
  unresolveReviewThread(input: { threadId: $thread }) { thread { id } }
}";

/// Everything written on pull request `number`. `prefix` is where the project's folder sits in
/// the repository, empty at its root.
pub fn fetch(owner: &str, repo: &str, number: u64, prefix: &str) -> AppResult<Conversation> {
    let variables = json!({ "owner": owner, "repo": repo, "number": number });
    let data = graphql(CONVERSATION, variables)?;
    let pull = &data["repository"]["pullRequest"];
    if pull.is_null() {
        return Err(AppError::NotFound("Can't find that pull request".into()));
    }
    Ok(parse(pull, prefix))
}

/// How many messages the pull requests opened from `branch` have, by number.
pub fn counts(owner: &str, repo: &str, branch: &str) -> AppResult<HashMap<u64, MessageCount>> {
    let variables = json!({ "owner": owner, "repo": repo, "branch": branch });
    let data = graphql(COUNTS, variables)?;
    Ok(nodes(&data["repository"]["pullRequests"])
        .filter_map(|pull| Some((pull["number"].as_u64()?, count(pull))))
        .collect())
}

/// Writes on pull request `number`: a reply in `thread`, else a comment of its own. Returns what
/// the user has to know about it when nobody else can read it yet.
pub fn comment(
    owner: &str,
    repo: &str,
    number: u64,
    body: &str,
    thread: Option<&str>,
) -> AppResult<Option<String>> {
    let body = check_body(body)?;
    match thread {
        Some(thread) => {
            let variables = json!({ "thread": check_id(thread)?, "body": body });
            graphql(REPLY, variables).map(|answer| reply_note(&answer))
        }
        None => {
            let path = format!("/repos/{owner}/{repo}/issues/{number}/comments");
            send(Verb::Post, &path, &json!({ "body": body })).map(|_| None)
        }
    }
}

/// GitHub adds a reply to the review the user has started and not sent, if there is one.
fn reply_note(answer: &Value) -> Option<String> {
    is_pending(&answer["addPullRequestReviewThreadReply"]["comment"])
        .then(|| "Saved in your unfinished review. Submit it on GitHub to send it".into())
}

/// Marks a thread as resolved, or as open again.
pub fn resolve(thread: &str, resolved: bool) -> AppResult<()> {
    let variables = json!({ "thread": check_id(thread)? });
    graphql(if resolved { RESOLVE } else { UNRESOLVE }, variables).map(|_| ())
}

/// A GraphQL id as GitHub writes them.
pub fn check_id(id: &str) -> AppResult<&str> {
    let known = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'=' | b'+' | b'/');
    if id.is_empty() || id.len() > 200 || !id.bytes().all(known) {
        return Err(AppError::InvalidInput("Invalid comment".into()));
    }
    Ok(id)
}

pub fn check_body(body: &str) -> AppResult<&str> {
    let body = body.trim();
    if body.is_empty() {
        Err(AppError::InvalidInput("Write a comment first".into()))
    } else if body.chars().count() > MAX_BODY {
        Err(AppError::InvalidInput("That comment is too long".into()))
    } else {
        Ok(body)
    }
}

fn nodes(connection: &Value) -> impl Iterator<Item = &Value> {
    connection["nodes"].as_array().into_iter().flatten()
}

fn string(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

fn line(v: &Value) -> Option<u32> {
    v.as_u64().and_then(|n| u32::try_from(n).ok())
}

fn has_text(v: &Value) -> bool {
    v["body"].as_str().is_some_and(|b| !b.trim().is_empty())
}

/// The user's own review, or a comment of it, not sent yet.
fn is_pending(v: &Value) -> bool {
    v["state"].as_str() == Some("PENDING")
}

/// What `parse` would show, without reading the texts of every thread.
fn count(pull: &Value) -> MessageCount {
    let sent = |connection: &Value| {
        let pending = nodes(connection).filter(|c| is_pending(c)).count();
        line(&connection["totalCount"])
            .unwrap_or_default()
            .saturating_sub(u32::try_from(pending).unwrap_or(u32::MAX))
    };
    let reviews = nodes(&pull["reviews"])
        .filter(|r| has_text(r) && !is_pending(r))
        .count();
    let mut count = MessageCount {
        total: sent(&pull["comments"]) + u32::try_from(reviews).unwrap_or(u32::MAX),
        unresolved: 0,
    };
    for thread in nodes(&pull["reviewThreads"]) {
        let written = sent(&thread["comments"]);
        count.total += written;
        if written > 0 && thread["isResolved"].as_bool() == Some(false) {
            count.unresolved += 1;
        }
    }
    count
}

fn parse(pull: &Value, prefix: &str) -> Conversation {
    let opener = pull["author"]["login"].as_str();
    let read = |v: &Value| message(v, opener);
    let single = |v: &Value, verdict| {
        let message = read(v)?;
        Some(ConversationItem {
            id: message.id.clone(),
            verdict,
            code: None,
            resolved: false,
            can_resolve: false,
            replies: false,
            resolvable: false,
            messages: vec![message],
        })
    };
    let comments = nodes(&pull["comments"]).filter_map(|c| single(c, None));
    let reviews = nodes(&pull["reviews"])
        .filter(|r| has_text(r) && !is_pending(r))
        .filter_map(|r| {
            let mut item = single(r, review_state(&r["state"]))?;
            // It was started earlier; this is when others could read it.
            if let (Some(sent), Some(first)) = (r["submittedAt"].as_str(), item.messages.first_mut())
            {
                first.created_at = sent.to_string();
            }
            Some(item)
        });
    let threads = nodes(&pull["reviewThreads"]).filter_map(|t| {
        let messages: Vec<PullMessage> = nodes(&t["comments"])
            .filter(|c| !is_pending(c))
            .filter_map(&read)
            .collect();
        let resolved = t["isResolved"].as_bool() == Some(true);
        let may = if resolved {
            &t["viewerCanUnresolve"]
        } else {
            &t["viewerCanResolve"]
        };
        (!messages.is_empty()).then(|| ConversationItem {
            id: string(&t["id"]),
            verdict: None,
            code: Some(code(t, prefix)),
            resolved,
            can_resolve: may.as_bool() == Some(true),
            replies: true,
            resolvable: true,
            messages,
        })
    });
    let mut items: Vec<ConversationItem> = comments.chain(reviews).chain(threads).collect();
    // Every date has the same format, so they sort as text.
    items.sort_by(|a, b| a.messages[0].created_at.cmp(&b.messages[0].created_at));

    let cut = |connection: &Value| {
        connection["totalCount"].as_u64() > Some(nodes(connection).count() as u64)
    };
    let truncated = ["comments", "reviews", "reviewThreads"]
        .iter()
        .any(|key| cut(&pull[*key]))
        || nodes(&pull["reviewThreads"]).any(|t| cut(&t["comments"]));
    Conversation { items, truncated }
}

fn message(v: &Value, opener: Option<&str>) -> Option<PullMessage> {
    // GitHub's own name for a deleted account.
    let author = v["author"]["login"].as_str().unwrap_or("ghost");
    Some(PullMessage {
        id: v["id"].as_str()?.to_string(),
        author: author.to_string(),
        avatar: v["author"]["avatarUrl"].as_str().map(String::from),
        role: author_role(&v["authorAssociation"]),
        bot: v["author"]["__typename"].as_str() == Some("Bot"),
        by_author: opener == Some(author),
        created_at: string(&v["createdAt"]),
        edited: !v["lastEditedAt"].is_null(),
        // Written on the web it comes with Windows line ends.
        body: string(&v["body"]).replace("\r\n", "\n"),
        url: string(&v["url"]),
    })
}

/// What GitHub says an author is to the repository; `None` for a passer-by.
pub fn author_role(association: &Value) -> Option<AuthorRole> {
    match association.as_str()? {
        "OWNER" => Some(AuthorRole::Owner),
        "MEMBER" => Some(AuthorRole::Member),
        "COLLABORATOR" => Some(AuthorRole::Collaborator),
        "CONTRIBUTOR" => Some(AuthorRole::Contributor),
        _ => None,
    }
}

/// How GitHub's words for a review read here; `None` for one that isn't sent.
pub fn review_state(state: &Value) -> Option<ReviewState> {
    match state.as_str()? {
        "APPROVED" => Some(ReviewState::Approved),
        "CHANGES_REQUESTED" => Some(ReviewState::ChangesRequested),
        "COMMENTED" => Some(ReviewState::Commented),
        "DISMISSED" => Some(ReviewState::Dismissed),
        _ => None,
    }
}

fn code(thread: &Value, prefix: &str) -> CommentedCode {
    let path = string(&thread["path"]);
    // Once the code moved on, only the lines it was written on are known.
    let (start, end) = match line(&thread["line"]) {
        Some(end) => (line(&thread["startLine"]), Some(end)),
        None => (line(&thread["originalStartLine"]), line(&thread["originalLine"])),
    };
    // Removed and added lines are numbered apart: across both, the first says nothing.
    let start_side = &thread["startDiffSide"];
    let start = start.filter(|_| start_side.is_null() || *start_side == thread["diffSide"]);
    let whole_file = thread["subjectType"].as_str() == Some("FILE");
    let lines = nodes(&thread["code"])
        .next()
        .and_then(|c| c["diffHunk"].as_str())
        .filter(|_| !whole_file)
        .map(git::hunk_lines)
        .unwrap_or_default();
    let end = end.filter(|_| !whole_file);
    CommentedCode {
        local_path: path.strip_prefix(prefix).map(String::from),
        path,
        start_line: end.and(start.or(end)),
        end_line: end,
        removed: thread["diffSide"].as_str() == Some("LEFT"),
        outdated: thread["isOutdated"].as_bool() == Some(true),
        lines,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(id: &str, login: &str, at: &str) -> Value {
        json!({
            "id": id, "author": { "__typename": "User", "login": login }, "body": format!("{id} text"),
            "createdAt": at, "lastEditedAt": null, "url": format!("https://github.com/{id}"),
        })
    }

    fn with(mut v: Value, more: Value) -> Value {
        v.as_object_mut()
            .expect("object")
            .extend(more.as_object().expect("object").clone());
        v
    }

    fn thread(id: &str, more: Value, comments: Vec<Value>) -> Value {
        let total = comments.len();
        with(
            json!({
                "id": id, "isResolved": false, "isOutdated": false,
                "viewerCanResolve": true, "viewerCanUnresolve": false,
                "path": "app/src/a.ts", "line": 12, "startLine": 11,
                "originalLine": 2, "originalStartLine": 1,
                "diffSide": "RIGHT", "subjectType": "LINE",
                "code": { "nodes": [{ "diffHunk": "@@ -1,2 +1,3 @@ fn x()\n one\n-two\n+2\n+3" }] },
                "comments": { "totalCount": total, "nodes": comments },
            }),
            more,
        )
    }

    fn pull(comments: Vec<Value>, reviews: Vec<Value>, threads: Vec<Value>) -> Value {
        let list = |nodes: Vec<Value>| json!({ "totalCount": nodes.len(), "nodes": nodes });
        json!({
            "number": 7,
            "author": { "login": "ana" },
            "comments": list(comments),
            "reviews": list(reviews),
            "reviewThreads": list(threads),
        })
    }

    #[test]
    fn everything_written_comes_in_the_order_it_was_written() {
        let review = |id: &str, body: &str, state: &str, at: &str| {
            with(
                message(id, "bob", at),
                json!({ "body": body, "state": state, "submittedAt": at }),
            )
        };
        let v = pull(
            vec![message("c1", "ana", "2026-01-03T00:00:00Z")],
            vec![
                review("r1", "Please fix", "CHANGES_REQUESTED", "2026-01-02T00:00:00Z"),
                // A review without a summary says nothing, and a pending one isn't sent.
                review("r2", " ", "COMMENTED", "2026-01-02T00:00:00Z"),
                review("r3", "Draft", "PENDING", "2026-01-02T00:00:00Z"),
            ],
            vec![thread(
                "t1",
                json!({}),
                vec![
                    message("m1", "bob", "2026-01-01T00:00:00Z"),
                    message("m2", "ana", "2026-01-04T00:00:00Z"),
                ],
            )],
        );
        let talk = parse(&v, "");
        let ids: Vec<&str> = talk.items.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, ["t1", "r1", "c1"]);
        assert_eq!(talk.items[1].verdict, Some(ReviewState::ChangesRequested));
        assert!(talk.items[1].code.is_none());
        assert!(!talk.truncated);
        let replies = &talk.items[0].messages;
        assert_eq!(replies.len(), 2);
        assert_eq!((replies[0].by_author, replies[1].by_author), (false, true));
        assert_eq!(count(&v), MessageCount { total: 4, unresolved: 1 });
    }

    #[test]
    fn a_thread_shows_its_file_lines_and_diff() {
        let at = "2026-01-01T00:00:00Z";
        let code = |more: Value, prefix: &str| {
            let v = pull(vec![], vec![], vec![thread("t", more, vec![message("m", "bob", at)])]);
            parse(&v, prefix).items.remove(0).code.expect("code")
        };
        let plain = code(json!({}), "");
        assert_eq!((plain.start_line, plain.end_line), (Some(11), Some(12)));
        assert_eq!(plain.local_path.as_deref(), Some("app/src/a.ts"));
        let shown: Vec<_> = plain.lines.iter().map(|l| (l.old_line, l.new_line, l.text.as_str())).collect();
        assert_eq!(
            shown,
            [
                (Some(1), Some(1), "one"),
                (Some(2), None, "two"),
                (None, Some(2), "2"),
                (None, Some(3), "3"),
            ]
        );

        // The project is a folder of the repository, or another one.
        assert_eq!(code(json!({}), "app/").local_path.as_deref(), Some("src/a.ts"));
        assert_eq!(code(json!({}), "other/").local_path, None);

        // The code moved on: only the original lines are known.
        let old = code(json!({ "line": null, "startLine": null, "isOutdated": true }), "");
        assert_eq!((old.start_line, old.end_line, old.outdated), (Some(1), Some(2), true));

        let one = code(json!({ "startLine": null, "diffSide": "LEFT" }), "");
        assert_eq!((one.start_line, one.end_line, one.removed), (Some(12), Some(12), true));

        // From a removed line to an added one: the two are numbered apart.
        let across = code(json!({ "startDiffSide": "LEFT", "startLine": 40 }), "");
        assert_eq!((across.start_line, across.end_line), (Some(12), Some(12)));
        let same = code(json!({ "startDiffSide": "RIGHT" }), "");
        assert_eq!((same.start_line, same.end_line), (Some(11), Some(12)));

        let file = code(
            json!({ "subjectType": "FILE", "line": null, "originalLine": null }),
            "",
        );
        assert_eq!((file.start_line, file.end_line), (None, None));
        assert!(file.lines.is_empty());
    }

    #[test]
    fn a_thread_can_be_resolved_and_opened_again_by_who_may() {
        let at = "2026-01-01T00:00:00Z";
        let item = |more: Value| {
            let v = pull(vec![], vec![], vec![thread("t", more, vec![message("m", "bob", at)])]);
            assert_eq!(count(&v).total, 1);
            let unresolved = count(&v).unresolved;
            let item = parse(&v, "").items.remove(0);
            (item.resolved, item.can_resolve, unresolved)
        };
        assert_eq!(item(json!({})), (false, true, 1));
        assert_eq!(item(json!({ "isResolved": true })), (true, false, 0));
        let again = json!({ "isResolved": true, "viewerCanUnresolve": true });
        assert_eq!(item(again), (true, true, 0));
    }

    #[test]
    fn what_the_user_has_not_sent_yet_is_neither_shown_nor_counted() {
        let at = "2026-01-01T00:00:00Z";
        let unsent = || with(message("p", "ana", at), json!({ "state": "PENDING" }));
        let v = pull(
            vec![],
            vec![],
            vec![
                thread("t1", json!({}), vec![message("m", "bob", at), unsent()]),
                thread("t2", json!({}), vec![unsent()]),
            ],
        );
        assert_eq!(parse(&v, "").items.len(), 1);
        assert_eq!(count(&v), MessageCount { total: 1, unresolved: 1 });
    }

    #[test]
    fn a_reply_that_waits_in_an_unfinished_review_is_told() {
        let answer = |state: &str| {
            json!({ "addPullRequestReviewThreadReply": { "comment": { "id": "x", "state": state } } })
        };
        assert_eq!(reply_note(&answer("SUBMITTED")), None);
        assert!(reply_note(&answer("PENDING")).is_some_and(|n| n.contains("review")));
    }

    #[test]
    fn deleted_accounts_bots_edits_and_long_talks_are_told() {
        let at = "2026-01-01T00:00:00Z";
        let ghost = with(message("a", "x", at), json!({ "author": null }));
        let bot = with(
            message("b", "helper", at),
            json!({
                "author": { "__typename": "Bot", "login": "helper", "avatarUrl": "https://a/1" },
                "authorAssociation": "OWNER", "lastEditedAt": at,
            }),
        );
        let mut v = pull(vec![ghost, bot], vec![], vec![]);
        v["comments"]["totalCount"] = json!(150);
        let talk = parse(&v, "");
        assert!(talk.truncated);
        let first = &talk.items[0].messages[0];
        assert_eq!((first.author.as_str(), first.bot, first.edited), ("ghost", false, false));
        let second = &talk.items[1].messages[0];
        assert_eq!((second.author.as_str(), second.bot, second.edited), ("helper", true, true));
        assert_eq!((first.avatar.as_deref(), first.role), (None, None));
        assert_eq!((second.avatar.as_deref(), second.role), (Some("https://a/1"), Some(AuthorRole::Owner)));
        // The count is GitHub's own, however many were read.
        assert_eq!(count(&v).total, 150);
    }

    #[test]
    fn only_ids_and_texts_github_takes_are_sent() {
        assert!(check_id("PRRT_kwDOA-b_c=").is_ok());
        assert!(check_id("").is_err());
        assert!(check_id("a b").is_err());
        assert!(check_id("a\"}").is_err());
        assert_eq!(check_body(" hi \n").expect("valid"), "hi");
        assert!(check_body(" \n").is_err());
        assert!(check_body(&"a".repeat(MAX_BODY + 1)).is_err());
    }
}
