//! Talks to the user's local Claude Code install: finds the binary, reads the
//! sign-in status and runs one chat turn. Plain Rust, no Tauri types.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::models::{ClaudeStatus, ModelInfo, Provider, ProviderState, TurnEvent};

/// Model aliases the `claude` CLI accepts, with the names the picker shows.
const MODELS: &[(&str, &str)] = &[
    ("sonnet", "Claude Sonnet 5.5"),
    ("opus", "Claude Opus 5.5"),
    ("haiku", "Claude Haiku 4.5"),
];

/// Effort levels `claude --effort` accepts, lowest first.
const EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max"];

const STATUS_TIMEOUT: Duration = Duration::from_secs(15);
const TURN_TIMEOUT: Duration = Duration::from_secs(5 * 60);

pub fn models() -> Vec<ModelInfo> {
    MODELS
        .iter()
        .map(|(id, name)| ModelInfo {
            id: (*id).to_string(),
            name: (*name).to_string(),
            provider: Provider::Claude,
        })
        .collect()
}

/// The name the picker shows for a model alias; the alias itself when it is unknown.
pub fn model_name(id: &str) -> String {
    MODELS
        .iter()
        .find(|(alias, _)| *alias == id)
        .map_or_else(|| id.to_string(), |(_, name)| (*name).to_string())
}

pub fn is_known_model(id: &str) -> bool {
    MODELS.iter().any(|(known, _)| *known == id)
}

/// What the agent may do on a turn. Only Claude takes one; Grok has its own flags.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Permission {
    /// Plans and reads, edits nothing.
    ReadOnly,
    /// Edits files, no shell.
    #[default]
    Edit,
    /// Edits files and runs a short list of read-only shell commands.
    EditShell,
    /// Everything, no prompts.
    Full,
}

/// Shell commands `Permission::EditShell` pre-approves.
const SAFE_SHELL: &[&str] = &[
    "Bash(rg:*)",
    "Bash(fd:*)",
    "Bash(bat:*)",
    "Bash(eza:*)",
    "Bash(git status:*)",
    "Bash(git diff:*)",
    "Bash(git log:*)",
];

impl Permission {
    /// The `--permission-mode` value.
    fn mode(self) -> &'static str {
        match self {
            Permission::ReadOnly => "plan",
            Permission::Edit | Permission::EditShell => "acceptEdits",
            Permission::Full => "bypassPermissions",
        }
    }

    /// The `claude` arguments for this level.
    fn args(self) -> Vec<&'static str> {
        let mut args = vec!["--permission-mode", self.mode()];
        if self == Permission::EditShell {
            args.push("--allowedTools");
            args.extend(SAFE_SHELL);
        }
        args
    }
}

pub fn is_known_effort(level: &str) -> bool {
    EFFORTS.contains(&level)
}

/// What one turn produced.
#[derive(Debug, PartialEq, Eq)]
pub struct TurnOutput {
    pub text: String,
    pub session_id: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum TurnError {
    NotInstalled,
    TimedOut,
    /// The user stopped the turn.
    Cancelled,
    /// The CLI ran but failed; the text is its own message.
    Failed(String),
}

/// How one turn runs, besides the prompt.
#[derive(Debug, Clone, Copy)]
pub struct TurnConfig<'a> {
    pub model: &'a str,
    /// Reasoning effort; only Claude takes one.
    pub effort: &'a str,
    /// What the agent may do; only Claude takes one.
    pub permission: Permission,
    /// Folders outside the working one the agent may read.
    pub extra_dirs: &'a [PathBuf],
    /// The conversation to resume.
    pub session_id: Option<&'a str>,
    /// Set by the user to stop the turn: the process is killed.
    pub cancel: &'a AtomicBool,
}

/// The `claude` command line tool.
pub struct ClaudeCli;

impl ClaudeCli {
    /// Finds `claude`: known install locations first, then the user's login shell,
    /// because an app opened from Finder does not inherit the shell's PATH.
    pub fn locate(&self) -> Option<PathBuf> {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let mut candidates = vec![
            PathBuf::from("/opt/homebrew/bin/claude"),
            PathBuf::from("/usr/local/bin/claude"),
        ];
        if let Some(home) = &home {
            candidates.push(home.join(".local/bin/claude"));
            candidates.push(home.join(".claude/local/claude"));
        }
        candidates
            .into_iter()
            .find(|p| p.is_file())
            .or_else(|| locate_with_login_shell("claude"))
    }

    pub fn status(&self) -> ClaudeStatus {
        let Some(bin) = self.locate() else {
            return status_only(ProviderState::NotInstalled);
        };
        let mut cmd = command(&bin);
        cmd.args(["auth", "status"]);
        match run_with_timeout(cmd, None, STATUS_TIMEOUT) {
            Ok(out) => parse_status(&out.stdout),
            Err(RunError::Spawn(_)) => status_only(ProviderState::NotInstalled),
            Err(RunError::TimedOut | RunError::Cancelled) => status_only(ProviderState::LoggedOut),
        }
    }

    /// Runs one prompt in `cwd` and returns the final answer, reporting the reply
    /// text to `on_event` as it is written. What Claude may do follows the
    /// thread's `Permission`; by default it edits files and the shell is denied.
    pub fn run_turn(
        &self,
        cwd: &Path,
        config: TurnConfig<'_>,
        prompt: &str,
        on_event: &mut dyn FnMut(TurnEvent),
    ) -> Result<TurnOutput, TurnError> {
        let bin = self.locate().ok_or(TurnError::NotInstalled)?;
        let first = self.run_once(&bin, cwd, config, prompt, &mut *on_event);
        // A deleted or unknown session cannot be resumed; start a fresh one instead.
        if let (Some(_), Err(TurnError::Failed(msg))) = (config.session_id, &first) {
            if msg.to_lowercase().contains("no conversation found") {
                let fresh = TurnConfig {
                    session_id: None,
                    ..config
                };
                return self.run_once(&bin, cwd, fresh, prompt, on_event);
            }
        }
        first
    }

    fn run_once(
        &self,
        bin: &Path,
        cwd: &Path,
        config: TurnConfig<'_>,
        prompt: &str,
        on_event: &mut dyn FnMut(TurnEvent),
    ) -> Result<TurnOutput, TurnError> {
        let mut cmd = command(bin);
        cmd.current_dir(cwd).args([
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--model",
            config.model,
            "--effort",
            config.effort,
        ]);
        cmd.args(config.permission.args());
        if let Some(id) = config.session_id {
            cmd.args(["--resume", id]);
        }
        // Variadic: keep it last, the prompt travels on stdin.
        if !config.extra_dirs.is_empty() {
            cmd.arg("--add-dir").args(config.extra_dirs);
        }
        let out = match run_streaming(cmd, Some(prompt), TURN_TIMEOUT, config.cancel, |line| {
            if let Some(event) = parse_stream_event(line) {
                on_event(event);
            }
        }) {
            Ok(out) => out,
            Err(RunError::Spawn(e)) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(TurnError::NotInstalled)
            }
            Err(RunError::Spawn(e)) => return Err(TurnError::Failed(e.to_string())),
            Err(RunError::TimedOut) => return Err(TurnError::TimedOut),
            Err(RunError::Cancelled) => return Err(TurnError::Cancelled),
        };
        match parse_result(&out.stdout) {
            Some(r) if !r.is_error => Ok(TurnOutput {
                text: r.text,
                session_id: r.session_id,
            }),
            Some(r) => Err(TurnError::Failed(r.text)),
            None => Err(TurnError::Failed(first_line(&out.stderr))),
        }
    }
}

pub(crate) fn command(bin: &Path) -> Command {
    let mut cmd = Command::new(bin);
    // The CLI may shell out to tools that live in the usual user paths.
    let mut path = String::from("/opt/homebrew/bin:/usr/local/bin:");
    if let Some(home) = std::env::var_os("HOME") {
        path.push_str(&Path::new(&home).join(".local/bin").to_string_lossy());
        path.push(':');
    }
    path.push_str(&std::env::var("PATH").unwrap_or_default());
    cmd.env("PATH", path);
    cmd
}

pub(crate) fn locate_with_login_shell(name: &str) -> Option<PathBuf> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let mut cmd = Command::new(shell);
    cmd.args(["-l", "-c", &format!("command -v {name}")]);
    let out = run_with_timeout(cmd, None, Duration::from_secs(5)).ok()?;
    let path = PathBuf::from(out.stdout.lines().last()?.trim());
    path.is_file().then_some(path)
}

fn status_only(state: ProviderState) -> ClaudeStatus {
    ClaudeStatus {
        state,
        email: None,
        plan: None,
    }
}

/// Reads the JSON `claude auth status` prints. Unknown fields are ignored.
fn parse_status(stdout: &str) -> ClaudeStatus {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(stdout.trim()) else {
        return status_only(ProviderState::LoggedOut);
    };
    if v["loggedIn"].as_bool() != Some(true) {
        return status_only(ProviderState::LoggedOut);
    }
    let text = |key: &str| v[key].as_str().filter(|s| !s.is_empty()).map(String::from);
    ClaudeStatus {
        state: ProviderState::Connected,
        email: text("email"),
        plan: text("subscriptionType"),
    }
}

struct ParsedResult {
    text: String,
    is_error: bool,
    session_id: Option<String>,
}

/// Finds the final `result` event in the CLI's stream-json output.
fn parse_result(stdout: &str) -> Option<ParsedResult> {
    stdout
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .rfind(|v| v["type"] == "result")
        .map(|v| ParsedResult {
            text: v["result"].as_str().unwrap_or_default().trim().to_string(),
            is_error: v["is_error"].as_bool().unwrap_or(false),
            session_id: v["session_id"].as_str().map(String::from),
        })
}

/// Reads one stream-json line as reply progress: text deltas, and a reset when the
/// agent starts a new message. Sub-agent events and everything else are ignored.
fn parse_stream_event(line: &str) -> Option<TurnEvent> {
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    if v["type"] != "stream_event" || !v["parent_tool_use_id"].is_null() {
        return None;
    }
    let event = &v["event"];
    match event["type"].as_str()? {
        "message_start" => Some(TurnEvent::Reset),
        "content_block_delta" if event["delta"]["type"] == "text_delta" => {
            let text = event["delta"]["text"].as_str().filter(|t| !t.is_empty())?;
            Some(TurnEvent::Delta {
                text: text.to_string(),
            })
        }
        _ => None,
    }
}

pub(crate) fn first_line(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("it exited without an answer")
        .to_string()
}

pub(crate) struct Captured {
    pub stdout: String,
    pub stderr: String,
    /// The process exited with status 0.
    pub success: bool,
}

pub(crate) enum RunError {
    Spawn(std::io::Error),
    TimedOut,
    Cancelled,
}

/// For runs the user cannot stop.
static NEVER: AtomicBool = AtomicBool::new(false);

/// Runs `cmd` with optional stdin and a deadline, capturing both streams.
pub(crate) fn run_with_timeout(
    cmd: Command,
    input: Option<&str>,
    timeout: Duration,
) -> Result<Captured, RunError> {
    run_streaming(cmd, input, timeout, &NEVER, |_| {})
}

/// Like `run_with_timeout`, and hands each stdout line (newline included) to
/// `on_line` as soon as the process writes it. Setting `cancel` kills the process.
pub(crate) fn run_streaming(
    mut cmd: Command,
    input: Option<&str>,
    timeout: Duration,
    cancel: &AtomicBool,
    mut on_line: impl FnMut(&str),
) -> Result<Captured, RunError> {
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(RunError::Spawn)?;

    // Every pipe is serviced on its own thread so a full pipe never blocks the child.
    if let Some(mut stdin) = child.stdin.take() {
        let input = input.unwrap_or_default().to_string();
        thread::spawn(move || {
            let _ = stdin.write_all(input.as_bytes());
        });
    }
    let (lines, incoming) = mpsc::channel::<String>();
    let stdout_pipe = child.stdout.take();
    let out = thread::spawn(move || {
        let Some(pipe) = stdout_pipe else { return };
        let mut reader = BufReader::new(pipe);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    if lines
                        .send(String::from_utf8_lossy(&buf).into_owned())
                        .is_err()
                    {
                        break;
                    }
                }
            }
        }
    });
    let stderr_pipe = child.stderr.take();
    let err = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let started = Instant::now();
    let mut stdout = String::new();
    // The deadline is checked between lines, so a silent process still times out.
    loop {
        if cancel.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(RunError::Cancelled);
        }
        if started.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err(RunError::TimedOut);
        }
        match incoming.recv_timeout(Duration::from_millis(100)) {
            Ok(line) => {
                on_line(&line);
                stdout.push_str(&line);
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    // Stdout is closed; the process is exiting.
    let success = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if started.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(RunError::TimedOut);
            }
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(RunError::Spawn(e)),
        }
    };
    let _ = out.join();
    Ok(Captured {
        stdout,
        stderr: err.join().unwrap_or_default(),
        success,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_args_per_level() {
        assert_eq!(Permission::default(), Permission::Edit);
        assert_eq!(Permission::ReadOnly.args(), ["--permission-mode", "plan"]);
        assert_eq!(Permission::Edit.args(), ["--permission-mode", "acceptEdits"]);
        assert_eq!(
            Permission::EditShell.args(),
            [
                "--permission-mode",
                "acceptEdits",
                "--allowedTools",
                "Bash(rg:*)",
                "Bash(fd:*)",
                "Bash(bat:*)",
                "Bash(eza:*)",
                "Bash(git status:*)",
                "Bash(git diff:*)",
                "Bash(git log:*)",
            ]
        );
        assert_eq!(Permission::Full.args(), ["--permission-mode", "bypassPermissions"]);
    }

    #[test]
    fn permission_serializes_camel_case() {
        assert_eq!(serde_json::to_string(&Permission::EditShell).unwrap(), "\"editShell\"");
        assert_eq!(serde_json::from_str::<Permission>("\"readOnly\"").unwrap(), Permission::ReadOnly);
    }

    #[test]
    fn status_reads_connected_account() {
        let s = parse_status(r#"{"loggedIn":true,"email":"a@b.c","subscriptionType":"pro"}"#);
        assert_eq!(s.state, ProviderState::Connected);
        assert_eq!(s.plan.as_deref(), Some("pro"));
        assert_eq!(
            parse_status(r#"{"loggedIn":false}"#).state,
            ProviderState::LoggedOut
        );
        assert_eq!(parse_status("garbage").state, ProviderState::LoggedOut);
    }

    #[test]
    fn result_event_is_taken_from_the_stream() {
        let out = r#"{"type":"system","subtype":"init"}
{"type":"assistant","message":{}}
{"type":"result","is_error":false,"result":" Hi there ","session_id":"abc"}"#;
        let r = parse_result(out).expect("result event");
        assert_eq!(r.text, "Hi there");
        assert_eq!(r.session_id.as_deref(), Some("abc"));
        assert!(parse_result("not json").is_none());
    }

    #[test]
    fn stream_events_become_text_deltas_and_resets() {
        let delta = r#"{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}}"#;
        assert_eq!(
            parse_stream_event(delta),
            Some(TurnEvent::Delta { text: "Hi".into() })
        );
        let start = r#"{"type":"stream_event","event":{"type":"message_start"}}"#;
        assert_eq!(parse_stream_event(start), Some(TurnEvent::Reset));
        // A sub-agent's text is not part of the reply.
        let sub_agent = delta.replace("null", "\"toolu_1\"");
        assert_eq!(parse_stream_event(&sub_agent), None);
        assert_eq!(parse_stream_event(r#"{"type":"assistant"}"#), None);
    }

    #[test]
    fn streaming_run_reports_each_line_as_it_is_written() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "printf 'one\\ntwo\\n'"]);
        let mut lines = Vec::new();
        let out = run_streaming(cmd, None, Duration::from_secs(5), &NEVER, |l| {
            lines.push(l.to_string())
        })
        .ok()
        .expect("sh runs");
        assert_eq!(lines, ["one\n", "two\n"]);
        assert_eq!(out.stdout, "one\ntwo\n");
    }
}
