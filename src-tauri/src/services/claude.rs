//! Talks to the user's local Claude Code install: finds the binary, reads the
//! sign-in status and runs one chat turn. Plain Rust, no Tauri types.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::models::{ClaudeStatus, ModelUsage, PlanUsage, ProviderState, TurnEvent};
use crate::services::builtin_skills::{BuiltinSkill, BuiltinSkillSource};
use crate::services::claude_models::{parse_models, ClaudeModel};
use crate::services::claude_plan::parse_plan_usage;
use crate::services::claude_skills::parse_skills;
use crate::services::claude_stream::StreamParser;

/// Effort levels `claude --effort` accepts, lowest first.
pub(crate) const EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max"];

const STATUS_TIMEOUT: Duration = Duration::from_secs(15);

/// For a control request: a question to the CLI that sends no prompt.
const CONTROL_TIMEOUT: Duration = Duration::from_secs(20);

/// How long a turn may stay silent. Not a limit on the turn: a long one keeps writing lines.
/// Above the 10 minutes Claude Code itself waits for background work before it gives up.
const TURN_SILENCE: Duration = Duration::from_secs(15 * 60);

/// How long a stopped process gets to end by itself, so it can stop its own commands.
const STOP_GRACE: Duration = Duration::from_secs(2);

/// How often a run looks at its deadline and whether it was stopped.
const TICK: Duration = Duration::from_millis(100);

/// Asks the CLI what it offers, without sending a prompt.
const INITIALIZE: &str =
    "{\"type\":\"control_request\",\"request_id\":\"1\",\"request\":{\"subtype\":\"initialize\"}}\n";

/// Asks for the subscription's limits, without sending a prompt.
const GET_USAGE: &str =
    "{\"type\":\"control_request\",\"request_id\":\"1\",\"request\":{\"subtype\":\"get_usage\"}}\n";

/// Asks for the skills, without sending a prompt.
const RELOAD_SKILLS: &str =
    "{\"type\":\"control_request\",\"request_id\":\"1\",\"request\":{\"subtype\":\"reload_skills\"}}\n";

/// Runs `cmd`, sends it `request` and returns the first answer `parse` reads in its lines,
/// ending the process as soon as it is read.
fn control_request<T>(
    cmd: Command,
    request: &str,
    timeout: Duration,
    parse: impl Fn(&str) -> Option<T>,
) -> Option<T> {
    let read = AtomicBool::new(false);
    let mut answer = None;
    // Stopping a run is how it is ended early, so its result is not an error here.
    let _ = run_streaming(
        cmd,
        Some(request),
        Deadline::Total(timeout),
        &read,
        |line| {
            if answer.is_none() {
                answer = parse(line);
                read.store(answer.is_some(), Ordering::SeqCst);
            }
        },
    );
    answer
}

fn read_models(cmd: Command, timeout: Duration) -> Option<Vec<ClaudeModel>> {
    control_request(cmd, INITIALIZE, timeout, parse_models)
}

fn read_plan(cmd: Command, timeout: Duration) -> Option<PlanUsage> {
    control_request(cmd, GET_USAGE, timeout, parse_plan_usage).flatten()
}

fn read_skills(cmd: Command, timeout: Duration) -> Option<Vec<BuiltinSkill>> {
    control_request(cmd, RELOAD_SKILLS, timeout, parse_skills).flatten()
}

/// Safe mode leaves out the user's, project's and plugins' skills and keeps every built-in one.
impl BuiltinSkillSource for ClaudeCli {
    fn fetch(&self, cwd: &Path) -> Option<Vec<BuiltinSkill>> {
        read_skills(self.control_command(cwd)?, CONTROL_TIMEOUT)
    }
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

/// How one turn ended.
#[derive(Debug, PartialEq, Eq)]
pub struct TurnEnd {
    /// The answer, or why there is none.
    pub answer: Result<String, TurnError>,
    /// The conversation to resume next turn, when the agent got as far as opening one.
    pub session_id: Option<String>,
    /// The tokens it used, per model. A stopped or failed turn used some too.
    pub usage: Vec<ModelUsage>,
}

impl TurnEnd {
    pub fn failed(error: TurnError) -> Self {
        TurnEnd {
            answer: Err(error),
            session_id: None,
            usage: Vec::new(),
        }
    }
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
    /// Reasoning effort, `None` to leave the CLI's own; only Claude takes one.
    pub effort: Option<&'a str>,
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
            Ok(stdout) => parse_status(&stdout),
            Err(RunError::Spawn(_)) => status_only(ProviderState::NotInstalled),
            Err(RunError::TimedOut | RunError::Cancelled) => status_only(ProviderState::LoggedOut),
        }
    }

    /// The models this account can use, or `None` when the CLI can't say.
    pub fn models(&self, cwd: &Path) -> Option<Vec<ClaudeModel>> {
        read_models(self.control_command(cwd)?, CONTROL_TIMEOUT)
    }

    /// The subscription's limits, or `None` when the CLI can't say.
    pub fn plan_usage(&self, cwd: &Path) -> Option<PlanUsage> {
        read_plan(self.control_command(cwd)?, CONTROL_TIMEOUT)
    }

    /// `claude` set up to answer a control request. Safe mode keeps the user's hooks,
    /// plugins and MCP servers out of a run that only asks a question.
    fn control_command(&self, cwd: &Path) -> Option<Command> {
        let mut cmd = command(&self.locate()?);
        cmd.current_dir(cwd).args([
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--no-session-persistence",
            "--safe-mode",
        ]);
        Some(cmd)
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
    ) -> TurnEnd {
        let Some(bin) = self.locate() else {
            return TurnEnd::failed(TurnError::NotInstalled);
        };
        let first = self.run_once(&bin, cwd, config, prompt, &mut *on_event);
        // A deleted or unknown session cannot be resumed; start a fresh one instead.
        if let (Some(_), Err(TurnError::Failed(msg))) = (config.session_id, &first.answer) {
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
    ) -> TurnEnd {
        let mut cmd = command(bin);
        // The checklist tools, which newer models only get on request, and what sub-agents
        // write, which is their report. Older versions ignore both.
        cmd.env("CLAUDE_CODE_ENABLE_TODO_TOOLS", "1")
            .env("CLAUDE_CODE_FORWARD_SUBAGENT_TEXT", "1");
        cmd.current_dir(cwd).args([
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--model",
            config.model,
        ]);
        if let Some(effort) = config.effort {
            cmd.args(["--effort", effort]);
        }
        cmd.args(config.permission.args());
        if let Some(id) = config.session_id {
            cmd.args(["--resume", id]);
        }
        // Variadic: keep it last, the prompt travels on stdin.
        if !config.extra_dirs.is_empty() {
            cmd.arg("--add-dir").args(config.extra_dirs);
        }
        let mut parser = StreamParser::default();
        let limit = Deadline::Silence(TURN_SILENCE);
        let run = run_streaming(cmd, Some(prompt), limit, config.cancel, |line| {
            for event in parser.feed(line) {
                on_event(event);
            }
        });
        let answer = match (run, parser.result()) {
            (Err(e), _) => Err(e.into()),
            (Ok(_), Some(r)) if !r.is_error => Ok(r.text.clone()),
            (Ok(_), Some(r)) => Err(TurnError::Failed(r.text.clone())),
            (Ok(end), None) => Err(TurnError::Failed(first_line(&end.stderr))),
        };
        TurnEnd {
            answer,
            session_id: parser.session_id(),
            usage: parser.usage(),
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
    let stdout = run_with_timeout(cmd, None, Duration::from_secs(5)).ok()?;
    let path = PathBuf::from(stdout.lines().last()?.trim());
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

pub(crate) fn first_line(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("it exited without an answer")
        .to_string()
}

/// How a streamed run ended. Its stdout is gone: each line was handed over as it came.
pub(crate) struct Finished {
    pub stderr: String,
    /// The process exited with status 0.
    pub success: bool,
}

/// When a run has taken too long.
#[derive(Clone, Copy)]
pub(crate) enum Deadline {
    /// After this long, whatever it is doing.
    Total(Duration),
    /// After this long without a line on stdout.
    Silence(Duration),
}

pub(crate) enum RunError {
    Spawn(std::io::Error),
    TimedOut,
    Cancelled,
}

impl From<RunError> for TurnError {
    fn from(e: RunError) -> Self {
        match e {
            RunError::Spawn(e) if e.kind() == std::io::ErrorKind::NotFound => {
                TurnError::NotInstalled
            }
            RunError::Spawn(e) => TurnError::Failed(e.to_string()),
            RunError::TimedOut => TurnError::TimedOut,
            RunError::Cancelled => TurnError::Cancelled,
        }
    }
}

/// For runs the user cannot stop.
static NEVER: AtomicBool = AtomicBool::new(false);

/// Runs `cmd` with optional stdin and a deadline and returns what it printed.
pub(crate) fn run_with_timeout(
    cmd: Command,
    input: Option<&str>,
    timeout: Duration,
) -> Result<String, RunError> {
    let mut stdout = String::new();
    run_streaming(cmd, input, Deadline::Total(timeout), &NEVER, |line| {
        stdout.push_str(line)
    })?;
    Ok(stdout)
}

/// Hands each stdout line (newline included) to `on_line` as soon as the process writes it,
/// keeping none of them. Setting `cancel` stops the process.
pub(crate) fn run_streaming(
    mut cmd: Command,
    input: Option<&str>,
    deadline: Deadline,
    cancel: &AtomicBool,
    mut on_line: impl FnMut(&str),
) -> Result<Finished, RunError> {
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
    thread::spawn(move || {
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
    let (errors, stderr) = mpsc::channel::<String>();
    thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        let _ = errors.send(String::from_utf8_lossy(&buf).into_owned());
    });

    // The clock restarts with each line when only silence counts.
    let mut since = Instant::now();
    let (limit, restarts) = match deadline {
        Deadline::Total(limit) => (limit, false),
        Deadline::Silence(limit) => (limit, true),
    };
    let mut open = true;
    let mut exited = None;
    // The deadline is checked between lines, so a silent process still times out.
    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            stop(&mut child);
            return Err(RunError::Cancelled);
        }
        if since.elapsed() > limit {
            stop(&mut child);
            return Err(RunError::TimedOut);
        }
        if open {
            match incoming.recv_timeout(TICK) {
                Ok(line) => {
                    on_line(&line);
                    if restarts {
                        since = Instant::now();
                    }
                    continue;
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => open = false,
            }
        }
        // It is over once it exited and has nothing more to say. A command it left running can
        // hold its pipes open for as long as it likes, so a quiet tick after the exit counts too.
        match exited {
            Some(status) => break status,
            None => exited = child.try_wait().map_err(RunError::Spawn)?,
        }
        if !open && exited.is_none() {
            thread::sleep(Duration::from_millis(10));
        }
    };
    Ok(Finished {
        stderr: stderr.recv_timeout(TICK).unwrap_or_default(),
        success: status.success(),
    })
}

/// Asks the process to end (SIGTERM) and kills it when it does not. A CLI killed outright
/// leaves the commands it was running behind, still using the machine.
fn stop(child: &mut Child) {
    let asked = Command::new("/bin/kill")
        .args(["-TERM", &child.id().to_string()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    let since = Instant::now();
    while asked && since.elapsed() < STOP_GRACE {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    let _ = child.kill();
    let _ = child.wait();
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
    fn models_are_read_without_waiting_for_the_process_to_end() {
        let mut cmd = Command::new("sh");
        cmd.args([
            "-c",
            r#"read request
            case "$request" in *initialize*) ;; *) exit 1 ;; esac
            echo '{"type":"system","subtype":"hook_started"}'
            echo '{"type":"control_response","response":{"subtype":"success","response":{"models":[{"value":"opus","displayName":"Opus"}]}}}'
            exec sleep 30"#,
        ]);
        let started = Instant::now();
        let models = read_models(cmd, Duration::from_secs(20)).expect("a list");
        assert_eq!(models[0].id, "opus");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_cli_that_never_answers_gives_no_models() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "exec sleep 30"]);
        assert_eq!(read_models(cmd, Duration::from_millis(300)), None);
    }

    #[test]
    fn plan_usage_is_read_without_waiting_for_the_process_to_end() {
        let mut cmd = Command::new("sh");
        cmd.args([
            "-c",
            r#"read request
            case "$request" in *get_usage*) ;; *) exit 1 ;; esac
            echo '{"type":"system","subtype":"hook_started"}'
            echo '{"type":"control_response","response":{"subtype":"success","response":{"subscription_type":"max","rate_limits":{"five_hour":{"utilization":4}}}}}'
            exec sleep 30"#,
        ]);
        let started = Instant::now();
        let usage = read_plan(cmd, Duration::from_secs(20)).expect("an answer");
        assert_eq!(usage.plan.as_deref(), Some("max"));
        assert_eq!(usage.limits[0].percent, 4.0);
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_refused_usage_request_does_not_wait_for_the_timeout() {
        let mut cmd = Command::new("sh");
        cmd.args([
            "-c",
            r#"echo '{"type":"control_response","response":{"subtype":"error","error":"no"}}'
            exec sleep 30"#,
        ]);
        let started = Instant::now();
        assert_eq!(read_plan(cmd, Duration::from_secs(20)), None);
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn built_in_skills_are_asked_with_a_control_request_and_no_prompt() {
        let mut cmd = Command::new("sh");
        cmd.args([
            "-c",
            r#"read request
            case "$request" in *control_request*reload_skills*) ;; *) exit 1 ;; esac
            echo '{"type":"control_response","response":{"subtype":"success","response":{"skills":[{"name":"verify","builtin":true}]}}}'
            exec sleep 30"#,
        ]);
        let started = Instant::now();
        let skills = read_skills(cmd, Duration::from_secs(20)).expect("a list");
        assert_eq!(skills[0].name, "verify");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn streaming_run_reports_each_line_as_it_is_written() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "printf 'one\\ntwo\\n'"]);
        let mut lines = Vec::new();
        let limit = Deadline::Total(Duration::from_secs(5));
        let end = run_streaming(cmd, None, limit, &NEVER, |l| lines.push(l.to_string()))
            .ok()
            .expect("sh runs");
        assert_eq!(lines, ["one\n", "two\n"]);
        assert!(end.success);
    }

    #[test]
    fn a_command_left_running_does_not_hold_the_run() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "sleep 5 & echo done"]);
        let started = Instant::now();
        let limit = Duration::from_secs(20);
        let out = run_with_timeout(cmd, None, limit).ok();
        assert_eq!(out.as_deref(), Some("done\n"));
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn a_silence_limit_does_not_end_a_run_that_keeps_writing() {
        let run = |script: &str| {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", script]);
            let limit = Deadline::Silence(Duration::from_millis(400));
            run_streaming(cmd, None, limit, &NEVER, |_| {})
        };
        assert!(run("for i in 1 2 3 4 5 6; do echo $i; sleep 0.1; done").is_ok());
        assert!(matches!(run("sleep 5"), Err(RunError::TimedOut)));
    }

    #[test]
    fn a_stopped_run_gets_to_clean_up() {
        let note = std::env::temp_dir().join(format!("tiny-coder-stop-{}", uuid::Uuid::new_v4()));
        let mut cmd = Command::new("sh");
        cmd.args([
            "-c",
            "trap 'echo bye > \"$NOTE\"; exit' TERM; echo ready; while :; do sleep 0.05; done",
        ])
        .env("NOTE", &note);
        let cancel = AtomicBool::new(false);
        let limit = Deadline::Total(Duration::from_secs(10));
        let run = run_streaming(cmd, None, limit, &cancel, |_| {
            cancel.store(true, Ordering::SeqCst)
        });
        assert!(matches!(run, Err(RunError::Cancelled)));
        assert_eq!(std::fs::read_to_string(&note).unwrap_or_default(), "bye\n");
        let _ = std::fs::remove_file(note);
    }
}
