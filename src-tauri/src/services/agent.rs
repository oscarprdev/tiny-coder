//! The coding agent behind a thread. `AgentProvider` is the strategy interface;
//! the app injects one implementation at startup: `ClaudeCodeAgent`, which uses
//! the user's local Claude Code. `OfflineAgent` stays as a no-op fallback.

use std::path::Path;
use std::sync::Arc;

use crate::error::AppResult;
use crate::models::{Message, MessageRole, Project, Thread};
use crate::services::claude::{ClaudeCli, TurnError};
use crate::services::workspace::{new_id, now_millis};

/// Everything a provider gets for one turn. `thread` carries the resumable session.
#[allow(dead_code)]
pub struct AgentRequest<'a> {
    pub project: &'a Project,
    /// The folder the thread works in: the project or one of its worktrees.
    pub cwd: &'a Path,
    pub thread: &'a Thread,
    pub prompt: &'a str,
    /// Model alias, already validated against the catalog.
    pub model: &'a str,
}

/// What a turn produced.
pub struct AgentReply {
    pub messages: Vec<Message>,
    /// The agent's conversation id, to resume the thread's context next turn.
    pub session_id: Option<String>,
}

pub trait AgentProvider: Send + Sync {
    /// Shown in the composer, e.g. "Claude Code".
    fn display_name(&self) -> &str;
    /// Produces the agent's reply for one user prompt. Failures the user can act on
    /// (not signed in, not installed) come back as a reply message, not an `Err`.
    fn respond(&self, request: AgentRequest<'_>) -> AppResult<AgentReply>;
}

fn assistant_message(text: String) -> Message {
    Message {
        id: new_id(),
        role: MessageRole::Assistant,
        text,
        created_at: now_millis(),
    }
}

/// Answers with a notice; nothing runs.
#[allow(dead_code)]
pub struct OfflineAgent;

impl AgentProvider for OfflineAgent {
    fn display_name(&self) -> &str {
        "Claude Code · offline"
    }

    fn respond(&self, request: AgentRequest<'_>) -> AppResult<AgentReply> {
        Ok(AgentReply {
            messages: vec![assistant_message(format!(
                "No agent is connected, so nothing ran in {}. Your message is saved in this thread.",
                request.project.name
            ))],
            session_id: None,
        })
    }
}

/// Runs each turn through the user's local Claude Code (their own subscription).
pub struct ClaudeCodeAgent {
    cli: Arc<ClaudeCli>,
}

impl ClaudeCodeAgent {
    pub fn new(cli: Arc<ClaudeCli>) -> Self {
        Self { cli }
    }
}

impl AgentProvider for ClaudeCodeAgent {
    fn display_name(&self) -> &str {
        "Claude Code"
    }

    fn respond(&self, request: AgentRequest<'_>) -> AppResult<AgentReply> {
        let result = self.cli.run_turn(
            request.cwd,
            request.model,
            request.thread.session_id.as_deref(),
            request.prompt,
        );
        Ok(match result {
            Ok(out) => AgentReply {
                messages: vec![assistant_message(if out.text.is_empty() {
                    "Claude Code returned no text.".to_string()
                } else {
                    out.text
                })],
                session_id: out.session_id,
            },
            Err(e) => AgentReply {
                messages: vec![assistant_message(describe_error(&e))],
                session_id: None,
            },
        })
    }
}

/// A short message for the thread that says what to do next.
fn describe_error(error: &TurnError) -> String {
    match error {
        TurnError::NotInstalled => {
            "Claude Code isn't installed. Install it, then run `claude login` in a terminal.".into()
        }
        TurnError::TimedOut => "Claude Code took too long to answer. Try again.".into(),
        TurnError::Failed(msg) => {
            let lower = msg.to_lowercase();
            if ["login", "not logged in", "authenticat", "oauth"]
                .iter()
                .any(|k| lower.contains(k))
            {
                "Claude Code isn't signed in. Run `claude login` in a terminal, then try again."
                    .into()
            } else {
                let short: String = msg.chars().take(300).collect();
                format!("Claude Code failed: {short}")
            }
        }
    }
}

/// Managed state holding the injected provider. Shared so a turn can run off the command thread.
pub struct Agent(pub Arc<dyn AgentProvider>);

impl Agent {
    pub fn new(provider: Arc<dyn AgentProvider>) -> Self {
        Self(provider)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_failures_ask_for_login() {
        let msg = describe_error(&TurnError::Failed("Please run /login".into()));
        assert!(msg.contains("claude login"));
        assert!(describe_error(&TurnError::Failed("boom".into())).starts_with("Claude Code failed"));
    }
}
