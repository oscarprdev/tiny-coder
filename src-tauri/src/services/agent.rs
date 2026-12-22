//! The coding agent behind a thread. `AgentProvider` is the strategy interface;
//! the app injects the implementations at startup: `ClaudeCodeAgent` (the user's local
//! Claude Code) and `GrokAgent` (their local Grok CLI). `Agent` picks one per turn from the
//! thread's model. `MeteredAgent` wraps either to count its tokens. `OfflineAgent` stays as a
//! no-op fallback.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;

use crate::error::AppResult;
use crate::models::{
    Message, MessageRole, ModelUsage, Project, Provider, StepKind, SubTask, Thread, ToolStep,
    TurnEvent,
};
use crate::services::claude::{ClaudeCli, Permission, TurnConfig, TurnEnd, TurnError};
use crate::services::claude_models::ModelCatalog;
use crate::services::grok::GrokCli;
use crate::services::skills::{with_skills, Requested};
use crate::services::usage::UsageStore;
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
    /// Skills the prompt asks for by name; Grok ignores them.
    pub skills: &'a [Requested],
    /// Set when the user stops the turn.
    pub cancel: &'a AtomicBool,
}

/// What a turn produced.
pub struct AgentReply {
    pub messages: Vec<Message>,
    /// The agent's conversation id, to resume the thread's context next turn. Set for a turn
    /// that was stopped or failed too, when the agent got that far.
    pub session_id: Option<String>,
    /// The agent ended the turn itself: it was not stopped and did not fail.
    pub completed: bool,
    /// The tokens it used, per model.
    pub usage: Vec<ModelUsage>,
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
        comments: Vec::new(),
        attachments: Vec::new(),
        step: None,
        duration_ms: None,
    }
}

fn assistant_message(text: String) -> Message {
    message(MessageRole::Assistant, text)
}

fn step_message(step: ToolStep) -> Message {
    Message {
        step: Some(step),
        ..message(MessageRole::Step, String::new())
    }
}

/// The step that carries the turn's checklist, which no tool call stands for.
fn tasks_step(tasks: Vec<SubTask>) -> ToolStep {
    ToolStep {
        output: Some(String::new()),
        tasks: Some(tasks),
        ..ToolStep::new(
            "tasks".into(),
            StepKind::Other,
            "Tasks".into(),
            String::new(),
        )
    }
}

/// The step of a skill that went in with the prompt: no tool call will say it was used.
fn loaded_skill(name: &str) -> TurnEvent {
    let step = ToolStep {
        output: Some(String::new()),
        skill: Some(name.to_string()),
        ..ToolStep::new(new_id(), StepKind::Other, "Skill".into(), name.to_string())
    };
    TurnEvent::Step { step: step.into() }
}

/// Passes an event on, and before the first one that shows the model answering, the steps held
/// back for it: a turn that never started must claim no skill. A retry or a failure the CLI
/// words as a message is not an answer.
fn release(waiting: &mut Vec<TurnEvent>, event: TurnEvent, on_event: &mut dyn FnMut(TurnEvent)) {
    if !matches!(event, TurnEvent::Notice { .. } | TurnEvent::Text { .. }) {
        waiting.drain(..).for_each(&mut *on_event);
    }
    on_event(event);
}

/// What a turn did so far, in order: the text blocks and steps become the turn's messages,
/// and the text still being written is kept in case the turn fails halfway.
#[derive(Default)]
struct TurnLog {
    messages: Vec<Message>,
    draft: String,
}

impl TurnLog {
    /// The step of a tool call. Looks from the end: results come soon after their call.
    fn step(&mut self, id: &str) -> Option<&mut ToolStep> {
        self.messages
            .iter_mut()
            .rev()
            .filter_map(|m| m.step.as_mut())
            .find(|s| s.id == id)
    }

    fn record(&mut self, event: &TurnEvent) {
        match event {
            TurnEvent::Delta { text } => self.draft.push_str(text),
            TurnEvent::Reset => self.draft.clear(),
            TurnEvent::Text { text } => {
                self.draft.clear();
                self.messages.push(assistant_message(text.clone()));
            }
            TurnEvent::Step { step } => self.messages.push(step_message(ToolStep::clone(step))),
            TurnEvent::StepResult {
                id,
                output,
                is_error,
                duration_ms,
            } => {
                if let Some(step) = self.step(id) {
                    step.output = Some(output.clone());
                    step.is_error = *is_error;
                    if duration_ms.is_some() {
                        step.duration_ms = *duration_ms;
                    }
                }
            }
            TurnEvent::StepProgress { id, progress } => {
                if let Some(step) = self.step(id) {
                    step.progress = Some(*progress);
                }
            }
            // One checklist per turn, where the agent first wrote it.
            TurnEvent::Tasks { tasks } => {
                let step = tasks_step(tasks.clone());
                match self.step(&step.id) {
                    Some(old) => *old = step,
                    None => self.messages.push(step_message(step)),
                }
            }
            TurnEvent::Notice { .. } => {}
        }
    }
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
            completed: true,
            usage: Vec::new(),
        })
    }
}

/// Runs each turn through the user's local Claude Code (their own subscription).
pub struct ClaudeCodeAgent {
    cli: Arc<ClaudeCli>,
    catalog: Arc<ModelCatalog>,
}

impl ClaudeCodeAgent {
    pub fn new(cli: Arc<ClaudeCli>, catalog: Arc<ModelCatalog>) -> Self {
        Self { cli, catalog }
    }
}

impl AgentProvider for ClaudeCodeAgent {
    fn respond(
        &self,
        request: AgentRequest<'_>,
        on_event: &mut dyn FnMut(TurnEvent),
    ) -> AppResult<AgentReply> {
        let started = Instant::now();
        let mut log = TurnLog::default();
        let mut inlined: Vec<TurnEvent> = request
            .skills
            .iter()
            .filter(|s| s.inline.is_some())
            .map(|s| loaded_skill(&s.name))
            .collect();
        let end = self.cli.run_turn(
            request.cwd,
            TurnConfig {
                model: request.model,
                effort: self.catalog.effort(request.model, request.effort),
                permission: request.permission,
                extra_dirs: request.extra_dirs,
                session_id: request.thread.session_id.as_deref(),
                cancel: request.cancel,
            },
            &with_skills(request.prompt, request.skills),
            &mut |event| {
                release(&mut inlined, event, &mut |event| {
                    log.record(&event);
                    on_event(event);
                });
            },
        );
        Ok(reply_from(end, log, started, "Claude Code", describe_error))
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
        let started = Instant::now();
        let mut log = TurnLog::default();
        let end = self.cli.run_turn(
            request.cwd,
            TurnConfig {
                model: request.model,
                effort: Some(request.effort),
                permission: request.permission,
                extra_dirs: request.extra_dirs,
                session_id: request.thread.session_id.as_deref(),
                cancel: request.cancel,
            },
            request.prompt,
            &mut |event| {
                log.record(&event);
                on_event(event);
            },
        );
        Ok(reply_from(end, log, started, "Grok", describe_grok_error))
    }
}

/// Adds what every turn of another provider used to the app's usage.
pub struct MeteredAgent<P> {
    inner: P,
    usage: Arc<UsageStore>,
}

impl<P: AgentProvider> MeteredAgent<P> {
    pub fn new(inner: P, usage: Arc<UsageStore>) -> Self {
        Self { inner, usage }
    }
}

impl<P: AgentProvider> AgentProvider for MeteredAgent<P> {
    fn respond(
        &self,
        request: AgentRequest<'_>,
        on_event: &mut dyn FnMut(TurnEvent),
    ) -> AppResult<AgentReply> {
        let reply = self.inner.respond(request, on_event)?;
        // Failing to save the count must not cost the user the reply.
        if let Err(e) = self.usage.record(&reply.usage, now_millis()) {
            log::warn!("could not save the usage of a turn: {e}");
        }
        Ok(reply)
    }
}

/// Turns what a CLI turn returned into the messages to save: the steps and text blocks it
/// went through, then its answer. `name` is the agent's name, for the reply when it wrote
/// nothing. The last message carries how long the turn ran.
fn reply_from(
    end: TurnEnd,
    log: TurnLog,
    started: Instant,
    name: &str,
    describe: fn(&TurnError) -> String,
) -> AgentReply {
    let TurnLog {
        mut messages,
        draft,
    } = log;
    let draft = draft.trim();
    let completed = end.answer.is_ok();
    match end.answer {
        // Keep what was written, then say the turn was stopped.
        Err(TurnError::Cancelled) => {
            if !draft.is_empty() {
                messages.push(assistant_message(draft.to_string()));
            }
            messages.push(message(MessageRole::Activity, "Stopped".into()));
        }
        Ok(text) => {
            let written = messages
                .iter()
                .rposition(|m| m.role == MessageRole::Assistant);
            match written {
                // The last text block is already the answer: keep one copy.
                Some(at) if at + 1 == messages.len() => {
                    if !text.is_empty() {
                        messages[at].text = text;
                    }
                }
                // A sub-agent was still finishing when it was written: the answer goes last.
                Some(at) if messages[at].text.trim() == text.trim() => {
                    let answer = messages.remove(at);
                    messages.push(answer);
                }
                _ if text.is_empty() => {
                    messages.push(assistant_message(format!("{name} returned no text.")))
                }
                _ => messages.push(assistant_message(text)),
            }
        }
        // Keep what was written, then say why there is no more.
        Err(e) if !draft.is_empty() || !messages.is_empty() => {
            if !draft.is_empty() {
                messages.push(assistant_message(draft.to_string()));
            }
            let note = format!("Interrupted. {}", describe(&e));
            messages.push(message(MessageRole::Activity, note));
        }
        Err(e) => messages.push(assistant_message(describe(&e))),
    }
    if let Some(last) = messages.last_mut() {
        last.duration_ms = Some(started.elapsed().as_millis() as u64);
    }
    AgentReply {
        messages,
        session_id: end.session_id,
        completed,
        usage: end.usage,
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
    use crate::models::{StepProgress, SubTaskStatus};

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

    fn end(answer: Result<String, TurnError>, log: TurnLog) -> AgentReply {
        let end = TurnEnd {
            answer,
            session_id: Some("s1".into()),
            usage: Vec::new(),
        };
        reply_from(end, log, Instant::now(), "Claude Code", describe_error)
    }

    #[test]
    fn a_stopped_or_failed_turn_keeps_its_work_and_its_session() {
        for (error, note) in [
            (TurnError::Cancelled, "Stopped"),
            (
                TurnError::Failed("Overloaded".into()),
                "Interrupted. Claude Code failed: Overloaded",
            ),
        ] {
            let mut log = TurnLog::default();
            log.record(&TurnEvent::Delta {
                text: "Half".into(),
            });
            let reply = end(Err(error), log);
            let texts: Vec<&str> = reply.messages.iter().map(|m| m.text.as_str()).collect();
            assert_eq!(texts, ["Half", note]);
            assert_eq!(reply.session_id.as_deref(), Some("s1"));
            assert!(!reply.completed);
        }
    }

    #[test]
    fn a_turn_saves_one_checklist_and_a_step_with_its_progress() {
        let task = |status| SubTask {
            id: "1".into(),
            title: "Write it".into(),
            status,
            active: None,
        };
        let progress = StepProgress {
            tool_uses: 2,
            tokens: 900,
        };
        let mut log = TurnLog::default();
        for event in [
            TurnEvent::Tasks {
                tasks: vec![task(SubTaskStatus::InProgress)],
            },
            TurnEvent::Step {
                step: ToolStep::new("a".into(), StepKind::Agent, "Agent".into(), "Look".into())
                    .into(),
            },
            TurnEvent::StepProgress {
                id: "a".into(),
                progress,
            },
            TurnEvent::Tasks {
                tasks: vec![task(SubTaskStatus::Completed)],
            },
        ] {
            log.record(&event);
        }
        let reply = end(Ok("Done.".into()), log);
        let steps: Vec<&ToolStep> = reply
            .messages
            .iter()
            .filter_map(|m| m.step.as_ref())
            .collect();
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0].tasks, Some(vec![task(SubTaskStatus::Completed)]));
        assert_eq!(steps[1].progress, Some(progress));
        assert!(reply.completed);
    }

    #[test]
    fn a_skill_sent_with_the_prompt_is_saved_as_a_loaded_step() {
        let mut log = TurnLog::default();
        log.record(&loaded_skill("ship"));
        let reply = end(Ok("Done.".into()), log);
        let step = reply.messages[0].step.as_ref().expect("a step");
        assert_eq!(step.skill.as_deref(), Some("ship"));
        assert_eq!(step.target, "ship");
        assert_eq!(step.output.as_deref(), Some(""));
        assert!(!step.is_error);
    }

    #[test]
    fn an_inlined_skill_shows_only_once_the_model_has_started() {
        let mut waiting = vec![loaded_skill("ship")];
        let mut seen = Vec::new();
        // A retry, or a failure the CLI words as a message, is not a turn that started.
        let before = [
            TurnEvent::Notice {
                text: "Retrying".into(),
            },
            TurnEvent::Text {
                text: "Not logged in".into(),
            },
        ];
        for event in before.clone() {
            release(&mut waiting, event, &mut |e| seen.push(e));
        }
        assert_eq!(seen, before);
        assert_eq!(waiting.len(), 1);

        seen.clear();
        for _ in 0..2 {
            release(&mut waiting, TurnEvent::Reset, &mut |e| seen.push(e));
        }
        assert!(matches!(
            seen.as_slice(),
            [TurnEvent::Step { .. }, TurnEvent::Reset, TurnEvent::Reset]
        ));
    }

    #[test]
    fn an_answer_written_before_the_last_steps_is_kept_once_at_the_end() {
        let mut log = TurnLog::default();
        log.record(&TurnEvent::Text {
            text: "Done.".into(),
        });
        log.record(&TurnEvent::Step {
            step: ToolStep::new("a".into(), StepKind::Read, "Read".into(), "a.txt".into()).into(),
        });
        let reply = end(Ok("Done.".into()), log);
        let answers = reply
            .messages
            .iter()
            .filter(|m| m.role == MessageRole::Assistant);
        assert_eq!(answers.count(), 1);
        let last = reply.messages.last().expect("an answer");
        assert_eq!(last.text, "Done.");
        assert!(last.duration_ms.is_some());
    }
}
