//! The coding agent behind a thread. `AgentProvider` is the strategy interface;
//! the app injects one implementation at startup. Today that is `OfflineAgent`,
//! later a Claude Code provider slots in without touching the commands.

use crate::error::AppResult;
use crate::models::{Message, MessageRole, Project, Thread};
use crate::services::workspace::{new_id, now_millis};

/// Everything a provider gets for one turn. `thread` and `prompt` are unused by
/// the offline placeholder and read by real providers.
#[allow(dead_code)]
pub struct AgentRequest<'a> {
    pub project: &'a Project,
    pub thread: &'a Thread,
    pub prompt: &'a str,
}

pub trait AgentProvider: Send + Sync {
    /// Shown in the composer, e.g. "Claude Code".
    fn display_name(&self) -> &str;
    /// Produces the agent's reply messages for one user prompt.
    fn respond(&self, request: AgentRequest<'_>) -> AppResult<Vec<Message>>;
}

/// Placeholder used until a real agent is connected. It answers with a notice
/// so the chat flow (send, persist, render) works end to end.
pub struct OfflineAgent;

impl AgentProvider for OfflineAgent {
    fn display_name(&self) -> &str {
        "Claude Code · offline"
    }

    fn respond(&self, request: AgentRequest<'_>) -> AppResult<Vec<Message>> {
        Ok(vec![Message {
            id: new_id(),
            role: MessageRole::Assistant,
            text: format!(
                "Claude Code isn't connected yet, so nothing ran in {}. Your message is saved in this thread.",
                request.project.name
            ),
            created_at: now_millis(),
        }])
    }
}

/// Managed state holding the injected provider.
pub struct Agent(pub Box<dyn AgentProvider>);

impl Agent {
    pub fn new(provider: Box<dyn AgentProvider>) -> Self {
        Self(provider)
    }
}
