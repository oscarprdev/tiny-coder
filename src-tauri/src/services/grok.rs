//! Talks to the user's local Grok CLI (`grok`, xAI's Grok Build): finds the binary,
//! reads whether a sign-in exists, signs in through the browser and runs one chat
//! turn. Plain Rust, no Tauri types.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::error::{AppError, AppResult};
use crate::models::{GrokStatus, ModelInfo, ModelUsage, Provider, ProviderState, TurnEvent};
use crate::services::builtin_skills::{BuiltinSkill, BuiltinSkillSource};
use crate::services::claude::{
    command, first_line, locate_with_login_shell, run_streaming, run_with_timeout, Deadline,
    RunError, TurnConfig, TurnEnd, TurnError,
};

const MODEL_PREFIX: &str = "grok:";
/// The only model for now: it runs without `--model`, so the CLI picks its default.
pub const DEFAULT_MODEL: &str = "grok:default";

const MODELS: &[(&str, &str)] = &[(DEFAULT_MODEL, "Grok")];

/// How long a turn may stay silent.
const TURN_SILENCE: Duration = Duration::from_secs(5 * 60);
const LOGIN_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const LOGOUT_TIMEOUT: Duration = Duration::from_secs(15);

pub fn models() -> Vec<ModelInfo> {
    MODELS
        .iter()
        .map(|(id, name)| ModelInfo {
            id: (*id).to_string(),
            name: (*name).to_string(),
            provider: Provider::Grok,
            efforts: Some(Vec::new()),
            overflow: false,
        })
        .collect()
}

/// The name the picker shows for a model id; the id itself when it is unknown.
pub fn model_name(id: &str) -> String {
    MODELS
        .iter()
        .find(|(known, _)| *known == id)
        .map_or_else(|| id.to_string(), |(_, name)| (*name).to_string())
}

pub fn is_known_model(id: &str) -> bool {
    MODELS.iter().any(|(known, _)| *known == id)
}

/// The `grok` command line tool.
pub struct GrokCli;

/// No verified way to ask `grok` which skills it ships with, so it reports none. Implement
/// this once there is one; the menu shows the group as soon as it returns skills.
impl BuiltinSkillSource for GrokCli {
    fn fetch(&self, _cwd: &Path) -> Option<Vec<BuiltinSkill>> {
        None
    }
}

impl GrokCli {
    /// Finds `grok`: known install locations first, then the user's login shell,
    /// because an app opened from Finder does not inherit the shell's PATH.
    pub fn locate(&self) -> Option<PathBuf> {
        let mut candidates = vec![
            PathBuf::from("/opt/homebrew/bin/grok"),
            PathBuf::from("/usr/local/bin/grok"),
        ];
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            candidates.push(home.join(".grok/bin/grok"));
            candidates.push(home.join(".local/bin/grok"));
        }
        candidates
            .into_iter()
            .find(|p| p.is_file())
            .or_else(|| locate_with_login_shell("grok"))
    }

    /// `grok` has no status command: it is connected when its sign-in file or an API key exists.
    /// The file is only checked for, never read.
    pub fn status(&self) -> GrokStatus {
        let state = if self.locate().is_none() {
            ProviderState::NotInstalled
        } else if has_credentials() {
            ProviderState::Connected
        } else {
            ProviderState::LoggedOut
        };
        GrokStatus { state }
    }

    /// Signs out and clears the cached credentials.
    pub fn logout(&self) {
        let Some(bin) = self.locate() else { return };
        let mut cmd = command(&bin);
        cmd.arg("logout");
        let _ = run_with_timeout(cmd, None, LOGOUT_TIMEOUT);
    }

    /// Runs one prompt in `cwd` and returns the final answer, reporting the reply text
    /// to `on_event` as it is written. Grok may edit files in `cwd`; shell commands are denied.
    pub fn run_turn(
        &self,
        cwd: &Path,
        config: TurnConfig<'_>,
        prompt: &str,
        on_event: &mut dyn FnMut(TurnEvent),
    ) -> TurnEnd {
        let Some(bin) = self.locate() else {
            return TurnEnd::failed(TurnError::NotInstalled);
        };
        let mut streamed = false;
        let first = run_once(&bin, cwd, config, prompt, &mut |event| {
            streamed = true;
            on_event(event);
        });
        // A session that cannot be resumed fails before anything is written; start a fresh one.
        if config.session_id.is_some()
            && !streamed
            && matches!(first.answer, Err(TurnError::Failed(_)))
        {
            let fresh = TurnConfig {
                session_id: None,
                ..config
            };
            return run_once(&bin, cwd, fresh, prompt, on_event);
        }
        first
    }
}

fn has_credentials() -> bool {
    let key = std::env::var("XAI_API_KEY").is_ok_and(|k| !k.trim().is_empty());
    key || std::env::var_os("HOME")
        .is_some_and(|home| Path::new(&home).join(".grok/auth.json").is_file())
}

fn run_once(
    bin: &Path,
    cwd: &Path,
    config: TurnConfig<'_>,
    prompt: &str,
    on_event: &mut dyn FnMut(TurnEvent),
) -> TurnEnd {
    let mut cmd = command(bin);
    // A prompt that starts with a dash would read as a flag.
    let prompt = if prompt.starts_with('-') {
        format!(" {prompt}")
    } else {
        prompt.to_string()
    };
    cmd.current_dir(cwd)
        .args(["-p", &prompt])
        .args(["--output-format", "streaming-json"])
        .args(["--no-alt-screen", "--no-auto-update", "--cwd"])
        .arg(cwd)
        // The same policy as Claude's `acceptEdits`: edits yes, shell no.
        .args(["--allow", "Edit(**)", "--deny", "Bash(*)"]);
    if config.model != DEFAULT_MODEL {
        cmd.args(["--model", config.model.trim_start_matches(MODEL_PREFIX)]);
    }
    if let Some(id) = config.session_id {
        cmd.args(["--resume", id]);
    }
    // No `--add-dir`: attached files are readable through a rule instead.
    for dir in config.extra_dirs {
        cmd.arg("--allow")
            .arg(format!("Read({}/**)", dir.display()));
    }

    let mut text = String::new();
    let mut session_id = None;
    let mut error = None;
    let mut usage = Vec::new();
    let limit = Deadline::Silence(TURN_SILENCE);
    let run = run_streaming(cmd, None, limit, config.cancel, |line| {
        let parsed = parse_line(line);
        if let Some(delta) = parsed.text {
            text.push_str(&delta);
            on_event(TurnEvent::Delta { text: delta });
        }
        session_id = parsed.session_id.or(session_id.take());
        error = parsed.error.or(error.take());
        // Only the run's last line carries it, for the whole prompt.
        usage.extend(parsed.usage);
    });
    let answer = match run {
        Ok(end) if end.success => Ok(text.trim().to_string()),
        Ok(end) => Err(TurnError::Failed(
            error.unwrap_or_else(|| first_line(&end.stderr)),
        )),
        Err(e) => Err(e.into()),
    };
    TurnEnd {
        answer,
        session_id,
        usage,
    }
}

/// What one `streaming-json` line says. Unknown lines and fields are ignored.
#[derive(Debug, Default, PartialEq, Eq)]
struct LineEvent {
    text: Option<String>,
    session_id: Option<String>,
    error: Option<String>,
    usage: Vec<ModelUsage>,
}

fn parse_line(line: &str) -> LineEvent {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
        return LineEvent::default();
    };
    let string =
        |value: &serde_json::Value| value.as_str().filter(|s| !s.is_empty()).map(String::from);
    let kind = v["type"].as_str().unwrap_or_default();
    let text = if kind == "text" {
        string(&v["text"]).or_else(|| string(&v["content"]))
    } else if v["sessionUpdate"] == "agent_message_chunk" {
        string(&v["content"]["text"])
    } else {
        None
    };
    LineEvent {
        text,
        session_id: string(&v["sessionId"]).or_else(|| string(&v["session_id"])),
        error: if kind == "error" {
            string(&v["message"]).or_else(|| string(&v["error"]))
        } else {
            None
        },
        usage: parse_usage(&v["modelUsage"]),
    }
}

/// The tokens per model a run ends with. Empty for the lines that carry none.
fn parse_usage(models: &serde_json::Value) -> Vec<ModelUsage> {
    let Some(models) = models.as_object() else {
        return Vec::new();
    };
    models
        .iter()
        .map(|(model, counts)| ModelUsage {
            model: model.clone(),
            provider: Provider::Grok,
            tokens: [
                "inputTokens",
                "cacheReadInputTokens",
                "cacheCreationInputTokens",
                "outputTokens",
            ]
            .iter()
            .filter_map(|key| counts[*key].as_u64())
            .sum(),
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoginOutcome {
    Connected,
    Denied,
    Expired,
    Cancelled,
}

/// One browser sign-in at a time. Starting or cancelling ends a login still waiting.
#[derive(Default)]
pub struct GrokAuth {
    current: Mutex<Option<Arc<AtomicBool>>>,
}

impl GrokAuth {
    /// Runs `grok login`, which opens the browser, and blocks until it ends. No polling: the
    /// answer is the process ending. Success needs exit 0 and a sign-in on disk; a non-zero
    /// exit means the user denied or cancelled in the browser.
    pub fn login(&self, cli: &GrokCli) -> AppResult<LoginOutcome> {
        let bin = cli
            .locate()
            .ok_or_else(|| AppError::InvalidInput("Grok isn't installed".into()))?;
        let cancel = Arc::new(AtomicBool::new(false));
        self.swap(Some(cancel.clone()));
        let mut cmd = command(&bin);
        cmd.arg("login");
        let limit = Deadline::Total(LOGIN_TIMEOUT);
        let result = run_streaming(cmd, None, limit, &cancel, |_| {});
        // Only clear the slot when no newer login took it.
        if self.current_is(&cancel) {
            self.swap(None);
        }
        match result {
            Ok(out) if out.success && cli.status().state == ProviderState::Connected => {
                Ok(LoginOutcome::Connected)
            }
            Ok(_) => Ok(LoginOutcome::Denied),
            Err(RunError::Cancelled) => Ok(LoginOutcome::Cancelled),
            Err(RunError::TimedOut) => Ok(LoginOutcome::Expired),
            Err(RunError::Spawn(e)) => Err(AppError::internal(e)),
        }
    }

    /// Ends a login that is still waiting.
    pub fn cancel(&self) {
        self.swap(None);
    }

    /// Replaces the running login's stop flag, stopping the old one.
    fn swap(&self, next: Option<Arc<AtomicBool>>) {
        let mut slot = self.current.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(old) = slot.take() {
            old.store(true, Ordering::SeqCst);
        }
        *slot = next;
    }

    fn current_is(&self, flag: &Arc<AtomicBool>) -> bool {
        let slot = self.current.lock().unwrap_or_else(|e| e.into_inner());
        slot.as_ref().is_some_and(|c| Arc::ptr_eq(c, flag))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_ids_are_grok_only_with_the_prefix() {
        assert!(is_known_model(DEFAULT_MODEL));
        assert!(!is_known_model("sonnet"));
        assert_eq!(Provider::of_model(DEFAULT_MODEL), Provider::Grok);
        assert_eq!(Provider::of_model("opus"), Provider::Claude);
    }

    #[test]
    fn lines_give_text_session_and_errors() {
        let text = parse_line(r#"{"type":"text","text":"Hi"}"#);
        assert_eq!(text.text.as_deref(), Some("Hi"));
        let chunk =
            parse_line(r#"{"sessionUpdate":"agent_message_chunk","content":{"text":"yo"}}"#);
        assert_eq!(chunk.text.as_deref(), Some("yo"));
        let end = parse_line(r#"{"type":"end","stopReason":"end_turn","sessionId":"abc"}"#);
        assert_eq!(end.session_id.as_deref(), Some("abc"));
        let err = parse_line(r#"{"type":"error","message":"not signed in"}"#);
        assert_eq!(err.error.as_deref(), Some("not signed in"));
        assert_eq!(parse_line("garbage"), LineEvent::default());
    }

    #[test]
    fn the_last_line_carries_the_tokens_per_model() {
        let end = parse_line(
            r#"{"type":"end","sessionId":"abc","modelUsage":{"grok-4.6":{"inputTokens":7210,"outputTokens":1893,"cacheReadInputTokens":41000,"modelCalls":7,"costUSD":0.01}}}"#,
        );
        assert_eq!(end.usage.len(), 1);
        assert_eq!(end.usage[0].model, "grok-4.6");
        assert_eq!(end.usage[0].tokens, 50_103);
    }

    #[test]
    fn a_new_login_stops_the_one_still_waiting() {
        let auth = GrokAuth::default();
        let first = Arc::new(AtomicBool::new(false));
        auth.swap(Some(first.clone()));
        auth.swap(Some(Arc::new(AtomicBool::new(false))));
        assert!(first.load(Ordering::SeqCst));
        auth.cancel();
    }
}
