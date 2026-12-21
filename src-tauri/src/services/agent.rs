//! The coding agent behind a thread. `AgentProvider` is the strategy interface;
//! the app injects the implementations at startup: `ClaudeCodeAgent` (the user's local
//! Claude Code) and `GrokAgent` (their local Grok CLI). `Agent` picks one per turn from the
//! thread's model. `OfflineAgent` stays as a no-op fallback.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use crate::error::AppResult;
use crate::models::{Message, MessageRole, Project, Provider, Thread, TurnEvent};
use crate::services::claude::{ClaudeCli, Permission, TurnConfig, TurnError, TurnOutput};
use crate::services::grok::GrokCli;
use crate::services::workspace::{new_id, now_millis};

/// Everything a provider gets for one turn. `thread` carries the resumable session;
/// `project` is only read by the offline fallback.
#[allow(dead_code)]
pub struct AgentRequest<'a> {
    pub project: &'a Project,
    /// The folder the thread works in: the project or one of its worktrees.
    pub cwd: &'a Path,
    pub thread: &'a Thread,
    pub prompt: &'a str,
    /// Model alias, already validated against the catalog.
    pub model: &'a str,
    /// Effort level, already validated.
    pub effort: &'a str,
    /// What Claude may do; Grok ignores it.
    pub permission: Permission,
    /// Folders outside `cwd` the agent may read (where attached files live).
    pub extra_dirs: &'a [PathBuf],
    /// Set when the user stops the turn.
    pub cancel: &'a AtomicBool,
}

/// What a turn produced.
pub struct AgentReply {
    pub messages: Vec<Message>,
    /// The agent's conversation id, to resume the thread's context next turn.
    pub session_id: Option<String>,
}

pub trait AgentProvider: Send + Sync {
    /// Produces the agent's reply for one user prompt. Failures the user can act on
    /// (not signed in, not installed) come back as a reply message, not an `Err`.
    /// `on_event` gets the reply text while it is written, before the turn ends.
    fn respond(
        &self,
        request: AgentRequest<'_>,
        on_event: &mut dyn FnMut(TurnEvent),
    ) -> AppResult<AgentReply>;
}

fn message(role: MessageRole, text: String) -> Message {
    Message {
        id: new_id(),
        role,
        text,
        created_at: now_millis(),
        references: Vec::new(),
    }
}

fn assistant_message(text: String) -> Message {
    message(MessageRole::Assistant, text)
}

/// Answers with a notice; nothing runs.
#[allow(dead_code)]
pub struct OfflineAgent;

impl AgentProvider for OfflineAgent {
    fn respond(
        &self,
        request: AgentRequest<'_>,
        on_event: &mut dyn FnMut(TurnEvent),
    ) -> AppResult<AgentReply> {
        let text = format!(
            "No agent is connected, so nothing ran in {}. Your message is saved in this thread.",
            request.project.name
        );
        on_event(TurnEvent::Delta { text: text.clone() });
        Ok(AgentReply {
            messages: vec![assistant_message(text)],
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
    fn respond(
        &self,
        request: AgentRequest<'_>,
        on_event: &mut dyn FnMut(TurnEvent),
    ) -> AppResult<AgentReply> {
        // The text streamed so far, kept in case the turn fails halfway.
        let mut draft = String::new();
        let result = self.cli.run_turn(
            request.cwd,
            TurnConfig {
                model: request.model,
                effort: request.effort,
                permission: request.permission,
                extra_dirs: request.extra_dirs,
                session_id: request.thread.session_id.as_deref(),
                cancel: request.cancel,
            },
            request.prompt,
            &mut |event| {
                match &event {
                    TurnEvent::Delta { text } => draft.push_str(text),
                    TurnEvent::Reset => draft.clear(),
                }
                on_event(event);
            },
        );
        Ok(reply_from(result, &draft, "Claude Code", describe_error))
    }
}

/// Runs each turn through the user's local Grok CLI.
pub struct GrokAgent {
    cli: Arc<GrokCli>,
}

impl GrokAgent {
    pub fn new(cli: Arc<GrokCli>) -> Self {
        Self { cli }
    }
}

impl AgentProvider for GrokAgent {
    fn respond(
        &self,
        request: AgentRequest<'_>,
        on_event: &mut dyn FnMut(TurnEvent),
    ) -> AppResult<AgentReply> {
        let mut draft = String::new();
        let result = self.cli.run_turn(
            request.cwd,
            TurnConfig {
                model: request.model,
                effort: request.effort,
                permission: request.permission,
                extra_dirs: request.extra_dirs,
                session_id: request.thread.session_id.as_deref(),
                cancel: request.cancel,
            },
            request.prompt,
            &mut |event| {
                if let TurnEvent::Delta { text } = &event {
                    draft.push_str(text);
                }
                on_event(event);
            },
        );
        Ok(reply_from(result, &draft, "Grok", describe_grok_error))
    }
}

/// Turns what a CLI turn returned into the messages to save. `name` is the agent's name,
/// for the reply when it wrote nothing.
fn reply_from(
    result: Result<TurnOutput, TurnError>,
    draft: &str,
    name: &str,
    describe: fn(&TurnError) -> String,
) -> AgentReply {
    let draft = draft.trim();
    match result {
        // Keep what was written, then say the turn was stopped.
        Err(TurnError::Cancelled) => {
            let mut messages = Vec::new();
            if !draft.is_empty() {
                messages.push(assistant_message(draft.to_string()));
            }
            messages.push(message(MessageRole::Activity, "Stopped".into()));
            AgentReply {
                messages,
                session_id: None,
            }
        }
        Ok(out) => AgentReply {
            messages: vec![assistant_message(if out.text.is_empty() {
                format!("{name} returned no text.")
            } else {
                out.text
            })],
            session_id: out.session_id,
        },
        Err(_) if !draft.is_empty() => AgentReply {
            messages: vec![
                assistant_message(draft.to_string()),
                message(MessageRole::Activity, "Interrupted".into()),
            ],
            session_id: None,
        },
        Err(e) => AgentReply {
            messages: vec![assistant_message(describe(&e))],
            session_id: None,
        },
    }
}

/// A short message for the thread that says what to do next.
fn describe_error(error: &TurnError) -> String {
    match error {
        TurnError::NotInstalled => {
            "Claude Code isn't installed. Install it, then run `claude login` in a terminal.".into()
        }
        TurnError::TimedOut => "Claude Code took too long to answer. Try again.".into(),
        TurnError::Cancelled => "Stopped.".into(),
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

fn describe_grok_error(error: &TurnError) -> String {
    match error {
        TurnError::NotInstalled => "Grok isn't installed. See Settings > Grok.".into(),
        TurnError::TimedOut => "Grok took too long to answer. Try again.".into(),
        TurnError::Cancelled => "Stopped.".into(),
        TurnError::Failed(msg) => {
            let lower = msg.to_lowercase();
            if [
                "login",
                "sign in",
                "signed in",
                "authenticat",
                "oauth",
                "unauthorized",
                "api key",
            ]
            .iter()
            .any(|k| lower.contains(k))
            {
                "Grok isn't signed in. Connect it in Settings > Grok, then try again.".into()
            } else {
                let short: String = msg.chars().take(300).collect();
                format!("Grok failed: {short}")
            }
        }
    }
}

/// Managed state holding the injected providers. Shared so a turn can run off the command thread.
pub struct Agent {
    claude: Arc<dyn AgentProvider>,
    grok: Arc<dyn AgentProvider>,
}

impl Agent {
    pub fn new(claude: Arc<dyn AgentProvider>, grok: Arc<dyn AgentProvider>) -> Self {
        Self { claude, grok }
    }

    /// The provider that runs `model`.
    pub fn for_model(&self, model: &str) -> Arc<dyn AgentProvider> {
        match Provider::of_model(model) {
            Provider::Claude => self.claude.clone(),
            Provider::Grok => self.grok.clone(),
        }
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

    #[test]
    fn grok_auth_failures_point_to_settings() {
        let msg = describe_grok_error(&TurnError::Failed("Unauthorized".into()));
        assert!(msg.contains("Settings > Grok"));
        assert!(describe_grok_error(&TurnError::Failed("boom".into())).starts_with("Grok failed"));
    }
}
