//! Talks to the user's local Grok CLI (`grok`, xAI's Grok Build): finds the binary,
//! reads whether a sign-in exists, signs in through the browser and runs one chat
//! turn. Plain Rust, no Tauri types.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use crate::error::{AppError, AppResult};
use crate::models::{ModelUsage, Provider, ProviderState, ProviderStatus, TurnEvent};
use crate::services::builtin_skills::{BuiltinSkill, BuiltinSkillSource};
use crate::services::model_catalog::CatalogModel;
use crate::services::process::{
    command, first_line, locate, run_streaming, run_with_timeout, Deadline, RunError, TERMINATE,
};
use crate::services::provider::{
    LoginOutcome, ProviderCli, Session, TurnConfig, TurnEnd, TurnError,
};

/// The only model for now: it runs without `--model`, so the CLI picks its default.
const DEFAULT_MODEL: &str = "default";

/// How long a turn may stay silent.
const TURN_SILENCE: Duration = Duration::from_secs(5 * 60);
const LOGIN_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const LOGOUT_TIMEOUT: Duration = Duration::from_secs(15);

/// Its only model, as `grok` has no verified way to list them.
pub fn fallback() -> Vec<CatalogModel> {
    vec![CatalogModel {
        id: DEFAULT_MODEL.into(),
        name: "Grok".into(),
        description: None,
        efforts: Some(Vec::new()),
        overflow: false,
    }]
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
    fn locate(&self) -> Option<PathBuf> {
        locate("grok", &[".grok/bin", ".local/bin"])
    }
}

impl ProviderCli for GrokCli {
    /// `grok` has no status command: it is connected when its sign-in file or an API key exists.
    /// The file is only checked for, never read.
    fn status(&self) -> ProviderStatus {
        let state = if self.locate().is_none() {
            ProviderState::NotInstalled
        } else if has_credentials() {
            ProviderState::Connected
        } else {
            ProviderState::LoggedOut
        };
        state.into()
    }

    /// Runs `grok login`, which opens the browser, and blocks until it ends. No polling: the
    /// answer is the process ending. Success needs exit 0 and a sign-in on disk; a non-zero
    /// exit means the user denied or cancelled in the browser.
    fn login(&self, cancel: &AtomicBool) -> AppResult<LoginOutcome> {
        let bin = self
            .locate()
            .ok_or_else(|| AppError::InvalidInput("Grok isn't installed".into()))?;
        let mut cmd = command(&bin);
        cmd.arg("login");
        let limit = Deadline::Total(LOGIN_TIMEOUT);
        match run_streaming(cmd, None, limit, cancel, TERMINATE, |_| {}) {
            Ok(out) if out.success && self.status().state == ProviderState::Connected => {
                Ok(LoginOutcome::Connected)
            }
            Ok(_) => Ok(LoginOutcome::Denied),
            Err(RunError::Cancelled) => Ok(LoginOutcome::Cancelled),
            Err(RunError::TimedOut) => Ok(LoginOutcome::Expired),
            Err(RunError::Spawn(e)) => Err(AppError::internal(e)),
        }
    }

    /// Signs out and clears the cached credentials. How it ended shows in the status.
    fn logout(&self) -> AppResult<()> {
        if let Some(bin) = self.locate() {
            let mut cmd = command(&bin);
            cmd.arg("logout");
            let _ = run_with_timeout(cmd, None, LOGOUT_TIMEOUT);
        }
        Ok(())
    }

    fn models(&self, _dir: &Path) -> Option<Vec<CatalogModel>> {
        None
    }

    /// Grok may edit files in `cwd`; shell commands are denied.
    fn run_turn(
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
        // This is Grok's alone, as its error for a missing session is not known: a CLI that had
        // already run tools would do the work twice.
        if config.session.is_some()
            && !streamed
            && matches!(first.answer, Err(TurnError::Failed(_)))
        {
            let fresh = TurnConfig {
                session: None,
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
        cmd.args(["--model", config.model]);
    }
    if let Some(session) = config.session {
        cmd.args(["--resume", &session.id]);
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
    let run = run_streaming(cmd, None, limit, config.cancel, TERMINATE, |line| {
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
        session: session_id.map(Session::from),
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::model_catalog::ModelCatalog;

    #[test]
    fn model_ids_are_grok_only_with_the_prefix() {
        let catalog = ModelCatalog::load(Provider::Grok, "/nowhere/models.json".into(), fallback());
        let id = &catalog.list()[0].id;
        assert_eq!(id, "grok:default");
        assert_eq!(catalog.cli_id(id), DEFAULT_MODEL);
        assert!(catalog.accepts(id, &[]));
        assert!(!catalog.accepts(DEFAULT_MODEL, &[]));
        assert_eq!(Provider::of_model(id), Some(Provider::Grok));
        assert_eq!(Provider::of_model("opus"), Some(Provider::Claude));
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
}
