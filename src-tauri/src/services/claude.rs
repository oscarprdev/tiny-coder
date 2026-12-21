//! Talks to the user's local Claude Code install: finds the binary, reads the
//! sign-in status and runs one chat turn. Plain Rust, no Tauri types.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use crate::models::{ClaudeState, ClaudeStatus, ModelInfo};

/// Model aliases the `claude` CLI accepts, with the names the picker shows.
const MODELS: &[(&str, &str)] = &[
    ("sonnet", "Claude Sonnet 5.5"),
    ("opus", "Claude Opus 5.5"),
    ("haiku", "Claude Haiku 4.5"),
];

const STATUS_TIMEOUT: Duration = Duration::from_secs(15);
const TURN_TIMEOUT: Duration = Duration::from_secs(5 * 60);

pub fn models() -> Vec<ModelInfo> {
    MODELS
        .iter()
        .map(|(id, name)| ModelInfo {
            id: (*id).to_string(),
            name: (*name).to_string(),
        })
        .collect()
}

pub fn is_known_model(id: &str) -> bool {
    MODELS.iter().any(|(known, _)| *known == id)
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
    /// The CLI ran but failed; the text is its own message.
    Failed(String),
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
            .or_else(locate_with_login_shell)
    }

    pub fn status(&self) -> ClaudeStatus {
        let Some(bin) = self.locate() else {
            return status_only(ClaudeState::NotInstalled);
        };
        let mut cmd = command(&bin);
        cmd.args(["auth", "status"]);
        match run_with_timeout(cmd, None, STATUS_TIMEOUT) {
            Ok(out) => parse_status(&out.stdout),
            Err(RunError::Spawn(_)) => status_only(ClaudeState::NotInstalled),
            Err(RunError::TimedOut) => status_only(ClaudeState::LoggedOut),
        }
    }

    /// Runs one prompt in `cwd` and returns the final answer. Read-only: Claude
    /// plans and answers but does not edit files.
    pub fn run_turn(
        &self,
        cwd: &Path,
        model: &str,
        session_id: Option<&str>,
        prompt: &str,
    ) -> Result<TurnOutput, TurnError> {
        let bin = self.locate().ok_or(TurnError::NotInstalled)?;
        let first = self.run_once(&bin, cwd, model, session_id, prompt);
        // A deleted or unknown session cannot be resumed; start a fresh one instead.
        if let (Some(_), Err(TurnError::Failed(msg))) = (session_id, &first) {
            if msg.to_lowercase().contains("no conversation found") {
                return self.run_once(&bin, cwd, model, None, prompt);
            }
        }
        first
    }

    fn run_once(
        &self,
        bin: &Path,
        cwd: &Path,
        model: &str,
        session_id: Option<&str>,
        prompt: &str,
    ) -> Result<TurnOutput, TurnError> {
        let mut cmd = command(bin);
        cmd.current_dir(cwd).args([
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--model",
            model,
            "--permission-mode",
            "plan",
        ]);
        if let Some(id) = session_id {
            cmd.args(["--resume", id]);
        }
        let out = match run_with_timeout(cmd, Some(prompt), TURN_TIMEOUT) {
            Ok(out) => out,
            Err(RunError::Spawn(e)) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(TurnError::NotInstalled)
            }
            Err(RunError::Spawn(e)) => return Err(TurnError::Failed(e.to_string())),
            Err(RunError::TimedOut) => return Err(TurnError::TimedOut),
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

fn command(bin: &Path) -> Command {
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

fn locate_with_login_shell() -> Option<PathBuf> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let mut cmd = Command::new(shell);
    cmd.args(["-l", "-c", "command -v claude"]);
    let out = run_with_timeout(cmd, None, Duration::from_secs(5)).ok()?;
    let path = PathBuf::from(out.stdout.lines().last()?.trim());
    path.is_file().then_some(path)
}

fn status_only(state: ClaudeState) -> ClaudeStatus {
    ClaudeStatus {
        state,
        email: None,
        plan: None,
    }
}

/// Reads the JSON `claude auth status` prints. Unknown fields are ignored.
fn parse_status(stdout: &str) -> ClaudeStatus {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(stdout.trim()) else {
        return status_only(ClaudeState::LoggedOut);
    };
    if v["loggedIn"].as_bool() != Some(true) {
        return status_only(ClaudeState::LoggedOut);
    }
    let text = |key: &str| v[key].as_str().filter(|s| !s.is_empty()).map(String::from);
    ClaudeStatus {
        state: ClaudeState::Connected,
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
        .filter(|v| v["type"] == "result")
        .next_back()
        .map(|v| ParsedResult {
            text: v["result"].as_str().unwrap_or_default().trim().to_string(),
            is_error: v["is_error"].as_bool().unwrap_or(false),
            session_id: v["session_id"].as_str().map(String::from),
        })
}

fn first_line(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("it exited without an answer")
        .to_string()
}

struct Captured {
    stdout: String,
    stderr: String,
}

enum RunError {
    Spawn(std::io::Error),
    TimedOut,
}

/// Runs `cmd` with optional stdin and a deadline, capturing both streams.
fn run_with_timeout(
    mut cmd: Command,
    input: Option<&str>,
    timeout: Duration,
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
    let reader = |pipe: Option<Box<dyn Read + Send>>| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut buf);
            }
            String::from_utf8_lossy(&buf).into_owned()
        })
    };
    let out = reader(child.stdout.take().map(|p| Box::new(p) as _));
    let err = reader(child.stderr.take().map(|p| Box::new(p) as _));

    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(RunError::TimedOut);
            }
            Ok(None) => thread::sleep(Duration::from_millis(100)),
            Err(e) => return Err(RunError::Spawn(e)),
        }
    }
    Ok(Captured {
        stdout: out.join().unwrap_or_default(),
        stderr: err.join().unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_reads_connected_account() {
        let s = parse_status(r#"{"loggedIn":true,"email":"a@b.c","subscriptionType":"pro"}"#);
        assert_eq!(s.state, ClaudeState::Connected);
        assert_eq!(s.plan.as_deref(), Some("pro"));
        assert_eq!(parse_status(r#"{"loggedIn":false}"#).state, ClaudeState::LoggedOut);
        assert_eq!(parse_status("garbage").state, ClaudeState::LoggedOut);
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
}
