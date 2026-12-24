//! Talks to the user's local Claude Code install: finds the binary, reads the
//! sign-in status and runs one chat turn. Plain Rust, no Tauri types.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::models::{PlanUsage, ProviderState, ProviderStatus, TurnEvent};
use crate::services::builtin_skills::{BuiltinSkill, BuiltinSkillSource};
use crate::services::claude_models::parse_models;
use crate::services::claude_plan::parse_plan_usage;
use crate::services::claude_skills::parse_skills;
use crate::services::claude_stream::StreamParser;
use crate::services::model_catalog::CatalogModel;
use crate::services::process::{
    ask, command, first_line, locate, run_pausable, run_with_timeout, Deadline, RunError, TERMINATE,
};
use crate::services::provider::{
    LoginOutcome, McpTarget, Permission, ProviderCli, Session, TurnConfig, TurnEnd, TurnError,
};

const STATUS_TIMEOUT: Duration = Duration::from_secs(15);

/// For a control request: a question to the CLI that sends no prompt.
const CONTROL_TIMEOUT: Duration = Duration::from_secs(20);

/// How long a turn may stay silent. Not a limit on the turn: a long one keeps writing lines.
/// Above the 10 minutes Claude Code itself waits for background work before it gives up.
const TURN_SILENCE: Duration = Duration::from_secs(15 * 60);

/// Asks the CLI what it offers, without sending a prompt.
const INITIALIZE: &str =
    "{\"type\":\"control_request\",\"request_id\":\"1\",\"request\":{\"subtype\":\"initialize\"}}\n";

/// Asks for the subscription's limits, without sending a prompt.
const GET_USAGE: &str =
    "{\"type\":\"control_request\",\"request_id\":\"1\",\"request\":{\"subtype\":\"get_usage\"}}\n";

/// Asks for the skills, without sending a prompt.
const RELOAD_SKILLS: &str =
    "{\"type\":\"control_request\",\"request_id\":\"1\",\"request\":{\"subtype\":\"reload_skills\"}}\n";

fn read_models(cmd: Command, timeout: Duration) -> Option<Vec<CatalogModel>> {
    ask(cmd, INITIALIZE, false, timeout, parse_models)
}

fn read_plan(cmd: Command, timeout: Duration) -> Option<PlanUsage> {
    ask(cmd, GET_USAGE, false, timeout, parse_plan_usage).flatten()
}

fn read_skills(cmd: Command, timeout: Duration) -> Option<Vec<BuiltinSkill>> {
    ask(cmd, RELOAD_SKILLS, false, timeout, parse_skills).flatten()
}

/// Safe mode leaves out the user's, project's and plugins' skills and keeps every built-in one.
impl BuiltinSkillSource for ClaudeCli {
    fn fetch(&self, cwd: &Path) -> Option<Vec<BuiltinSkill>> {
        read_skills(self.control_command(cwd)?, CONTROL_TIMEOUT)
    }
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

    /// The `claude` arguments for this level. No level but Full uses an MCP server without a rule
    /// that names it; with one, `plan` still refuses the tools not marked as read-only.
    fn args(self, mcp: &[McpTarget]) -> Vec<String> {
        let mut args = vec!["--permission-mode".to_string(), self.mode().into()];
        let mut allowed: Vec<String> = Vec::new();
        if self == Permission::EditShell {
            allowed.extend(SAFE_SHELL.iter().map(|rule| rule.to_string()));
        }
        if self != Permission::Full {
            allowed.extend(mcp.iter().map(|server| format!("mcp__{}", server.name)));
        }
        if !allowed.is_empty() {
            args.push("--allowedTools".into());
            args.extend(allowed);
        }
        args
    }
}

/// The servers of a turn, next to those of the user's own config.
fn mcp_args(mcp: &[McpTarget]) -> Vec<String> {
    if mcp.is_empty() {
        return Vec::new();
    }
    let servers: serde_json::Map<String, Value> = mcp
        .iter()
        .map(|server| {
            let mut entry = json!({"type": "http", "url": server.url});
            if let Some(headers) = &server.headers {
                entry["headersHelper"] = json!(headers);
            }
            (server.name.clone(), entry)
        })
        .collect();
    vec!["--mcp-config".into(), json!({ "mcpServers": servers }).to_string()]
}

/// The `claude` command line tool.
pub struct ClaudeCli;

impl ClaudeCli {
    fn locate(&self) -> Option<PathBuf> {
        locate("claude", &[".local/bin", ".claude/local"])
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
        cmd.args(config.permission.args(config.mcp))
            .args(mcp_args(config.mcp));
        if let Some(session) = config.session {
            cmd.args(["--resume", &session.id]);
        }
        // Variadic: keep it last, the prompt travels on stdin.
        if !config.extra_dirs.is_empty() {
            cmd.arg("--add-dir").args(config.extra_dirs);
        }
        let mut parser = StreamParser::default();
        let limit = Deadline::Silence(TURN_SILENCE);
        let run = run_pausable(
            cmd,
            Some(prompt),
            limit,
            config.cancel,
            config.pause,
            TERMINATE,
            |line| {
                for event in parser.feed(line) {
                    on_event(event);
                }
            },
        );
        let answer = match (run, parser.result()) {
            (Err(e), _) => Err(e.into()),
            (Ok(_), Some(r)) if !r.is_error => Ok(r.text.clone()),
            (Ok(_), Some(r)) => Err(TurnError::Failed(r.text.clone())),
            (Ok(end), None) => Err(TurnError::Failed(first_line(&end.stderr))),
        };
        TurnEnd {
            answer,
            session: parser.session_id().map(Session::from),
            usage: parser.usage(),
            note: None,
        }
    }
}

impl ProviderCli for ClaudeCli {
    fn status(&self) -> ProviderStatus {
        let Some(bin) = self.locate() else {
            return ProviderState::NotInstalled.into();
        };
        let mut cmd = command(&bin);
        cmd.args(["auth", "status"]);
        match run_with_timeout(cmd, None, STATUS_TIMEOUT) {
            Ok(stdout) => parse_status(&stdout),
            Err(RunError::Spawn(_)) => ProviderState::NotInstalled.into(),
            Err(RunError::TimedOut | RunError::Cancelled) => ProviderState::LoggedOut.into(),
        }
    }

    /// The app has no sign-in for it: that happens in a terminal.
    fn login(&self, _cancel: &AtomicBool) -> AppResult<LoginOutcome> {
        Err(AppError::InvalidInput(
            "Run `claude auth login` in a terminal to sign in.".into(),
        ))
    }

    fn logout(&self) -> AppResult<()> {
        Err(AppError::InvalidInput(
            "Run `claude auth logout` in a terminal to sign out.".into(),
        ))
    }

    /// The models this account can use.
    fn models(&self, dir: &Path) -> Option<Vec<CatalogModel>> {
        read_models(self.control_command(dir)?, CONTROL_TIMEOUT)
    }

    fn plan_usage(&self, dir: &Path) -> Option<PlanUsage> {
        read_plan(self.control_command(dir)?, CONTROL_TIMEOUT)
    }

    /// What Claude may do follows the thread's `Permission`; by default it edits files and the
    /// shell is denied.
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
        let first = self.run_once(&bin, cwd, config, prompt, &mut *on_event);
        // A deleted or unknown session cannot be resumed; start a fresh one instead.
        if let (Some(_), Err(TurnError::Failed(msg))) = (config.session, &first.answer) {
            if msg.to_lowercase().contains("no conversation found") {
                let fresh = TurnConfig {
                    session: None,
                    ..config
                };
                return self.run_once(&bin, cwd, fresh, prompt, on_event);
            }
        }
        first
    }
}

/// Reads the JSON `claude auth status` prints. Unknown fields are ignored.
fn parse_status(stdout: &str) -> ProviderStatus {
    let Ok(v) = serde_json::from_str::<Value>(stdout.trim()) else {
        return ProviderState::LoggedOut.into();
    };
    if v["loggedIn"].as_bool() != Some(true) {
        return ProviderState::LoggedOut.into();
    }
    let text = |key: &str| v[key].as_str().filter(|s| !s.is_empty()).map(String::from);
    ProviderStatus {
        account: text("email"),
        plan: text("subscriptionType"),
        ..ProviderState::Connected.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn permission_args_per_level() {
        assert_eq!(Permission::default(), Permission::Edit);
        assert_eq!(Permission::ReadOnly.args(&[]), ["--permission-mode", "plan"]);
        assert_eq!(Permission::Edit.args(&[]), ["--permission-mode", "acceptEdits"]);
        assert_eq!(
            Permission::EditShell.args(&[]),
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
        assert_eq!(Permission::Full.args(&[]), ["--permission-mode", "bypassPermissions"]);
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
}
