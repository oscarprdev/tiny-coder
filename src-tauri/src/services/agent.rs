//! The coding agent behind a thread. `AgentProvider` is the strategy interface; the app injects
//! `CliAgent` at startup, which runs each turn through the CLI of the thread's model (the user's
//! own subscription), inside `MeteredAgent`, which counts its tokens. `OfflineAgent` stays as a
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
use crate::services::provider::{
    Permission, ProviderEntry, Providers, Session, TurnConfig, TurnEnd, TurnError,
};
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
    /// The provider that runs `model`.
    pub provider: Provider,
    /// Model id, already checked.
    pub model: &'a str,
    /// Effort level, already validated.
    pub effort: &'a str,
    pub permission: Permission,
    /// Folders outside `cwd` the agent may read (where attached files live).
    pub extra_dirs: &'a [PathBuf],
    /// Skills the prompt asks for by name.
    pub skills: &'a [Requested],
    /// Set when the user stops the turn.
    pub cancel: &'a AtomicBool,
}

/// What a turn produced.
pub struct AgentReply {
    pub messages: Vec<Message>,
    /// The agent's conversation, to resume the thread's context next turn. Set for a turn
    /// that was stopped or failed too, when the agent got that far.
    pub session: Option<Session>,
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
        model: None,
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
fn loaded_skill(name: &str, model: &str) -> TurnEvent {
    let step = ToolStep {
        output: Some(String::new()),
        skill: Some(name.to_string()),
        skill_model: Some(model.to_string()),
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
            session: None,
            completed: true,
            usage: Vec::new(),
        })
    }
}

/// Runs each turn through the local CLI of its model's provider.
pub struct CliAgent {
    providers: Arc<Providers>,
}

impl CliAgent {
    pub fn new(providers: Arc<Providers>) -> Self {
        Self { providers }
    }
}

impl AgentProvider for CliAgent {
    fn respond(
        &self,
        request: AgentRequest<'_>,
        on_event: &mut dyn FnMut(TurnEvent),
    ) -> AppResult<AgentReply> {
        let started = Instant::now();
        let ProviderEntry { cli, catalog, .. } = self.providers.of(request.provider);
        let mut log = TurnLog::default();
        let mut inlined: Vec<TurnEvent> = request
            .skills
            .iter()
            .filter(|s| s.inline.is_some())
            .map(|s| loaded_skill(&s.name, request.model))
            .collect();
        let session = request.thread.session();
        let end = cli.run_turn(
            request.cwd,
            TurnConfig {
                model: catalog.cli_id(request.model),
                effort: catalog.effort(request.model, request.effort),
                permission: request.permission,
                extra_dirs: request.extra_dirs,
                session: session.as_ref(),
                cancel: request.cancel,
            },
            &with_skills(request.prompt, request.skills, request.provider),
            &mut |event| {
                release(&mut inlined, event, &mut |event| {
                    log.record(&event);
                    on_event(event);
                });
            },
        );
        Ok(reply_from(end, log, started, request.provider))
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
/// went through, then its answer. The last message carries how long the turn ran.
fn reply_from(end: TurnEnd, log: TurnLog, started: Instant, provider: Provider) -> AgentReply {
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
                    let name = wording(provider).name;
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
            let note = format!("Interrupted. {}", describe_error(&e, provider));
            messages.push(message(MessageRole::Activity, note));
        }
        Err(e) => messages.push(assistant_message(describe_error(&e, provider))),
    }
    if let Some(last) = messages.last_mut() {
        last.duration_ms = Some(started.elapsed().as_millis() as u64);
    }
    AgentReply {
        messages,
        session: end.session,
        completed,
        usage: end.usage,
    }
}

/// What a thread says about a provider that can't answer.
struct Wording {
    name: &'static str,
    /// What to do when it isn't installed.
    install: &'static str,
    /// What to do when it isn't signed in.
    sign_in: &'static str,
    /// What its CLI's errors have in them then, in lower case.
    signed_out: &'static [&'static str],
}

fn wording(provider: Provider) -> Wording {
    match provider {
        Provider::Claude => Wording {
            name: "Claude Code",
            install: "Install it, then run `claude auth login` in a terminal.",
            sign_in: "Run `claude auth login` in a terminal, then try again.",
            signed_out: &["login", "not logged in", "authenticat", "oauth"],
        },
        Provider::OpenAi => Wording {
            name: "Codex",
            install: "See Settings > OpenAI.",
            sign_in: "Connect it in Settings > OpenAI, then try again.",
            signed_out: &[
                "not logged in",
                "401 unauthorized",
                "log in again",
                "sign in again",
            ],
        },
        Provider::Grok => Wording {
            name: "Grok",
            install: "See Settings > Grok.",
            sign_in: "Connect it in Settings > Grok, then try again.",
            signed_out: &[
                "login",
                "sign in",
                "signed in",
                "authenticat",
                "oauth",
                "unauthorized",
                "api key",
            ],
        },
    }
}

/// A short message for the thread that says what to do next.
fn describe_error(error: &TurnError, provider: Provider) -> String {
    let Wording {
        name,
        install,
        sign_in,
        signed_out,
    } = wording(provider);
    match error {
        TurnError::NotInstalled => format!("{name} isn't installed. {install}"),
        TurnError::TimedOut => format!("{name} took too long to answer. Try again."),
        TurnError::Cancelled => "Stopped.".into(),
        TurnError::Failed(msg) => {
            let lower = msg.to_lowercase();
            if signed_out.iter().any(|k| lower.contains(k)) {
                format!("{name} isn't signed in. {sign_in}")
            } else {
                let short: String = msg.chars().take(300).collect();
                format!("{name} failed: {short}")
            }
        }
    }
}

/// Managed state holding the injected agent. Shared so a turn can run off the command thread.
pub struct Agent(pub Arc<dyn AgentProvider>);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{StepProgress, SubTaskStatus};

    #[test]
    fn auth_failures_ask_for_login() {
        let describe = |msg: &str| describe_error(&TurnError::Failed(msg.into()), Provider::Claude);
        assert!(describe("Please run /login").contains("claude auth login"));
        assert!(describe("boom").starts_with("Claude Code failed"));
    }

    #[test]
    fn grok_auth_failures_point_to_settings() {
        let describe = |msg: &str| describe_error(&TurnError::Failed(msg.into()), Provider::Grok);
        assert!(describe("Unauthorized").contains("Settings > Grok"));
        assert!(describe("boom").starts_with("Grok failed"));
    }

    fn end(answer: Result<String, TurnError>, log: TurnLog) -> AgentReply {
        let end = TurnEnd {
            answer,
            session: Some(String::from("s1").into()),
            usage: Vec::new(),
        };
        reply_from(end, log, Instant::now(), Provider::Claude)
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
            assert_eq!(reply.session.map(|s| s.id).as_deref(), Some("s1"));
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
        log.record(&loaded_skill("ship", "sonnet"));
        let reply = end(Ok("Done.".into()), log);
        let step = reply.messages[0].step.as_ref().expect("a step");
        assert_eq!(step.skill.as_deref(), Some("ship"));
        assert_eq!(step.target, "ship");
        assert_eq!(step.output.as_deref(), Some(""));
        assert!(!step.is_error);
    }

    #[test]
    fn an_inlined_skill_shows_only_once_the_model_has_started() {
        let mut waiting = vec![loaded_skill("ship", "sonnet")];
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
