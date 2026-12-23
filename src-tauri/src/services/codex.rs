//! Talks to the user's local Codex CLI (`codex`, OpenAI's): finds the binary, signs in through the
//! browser and runs one chat turn with `codex exec`. Who is signed in, the models and the plan's
//! limits come from `codex app-server`. Turns don't: starting a conversation there marks the folder
//! as trusted in the user's own config, for good. Plain Rust, no Tauri types.

use std::mem;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use serde_json::{json, Value};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;

use crate::error::{AppError, AppResult};
use crate::models::{
    ModelUsage, PlanLimit, PlanLimitKind, PlanUsage, Provider, ProviderState, ProviderStatus,
    TurnEvent,
};
use crate::services::builtin_skills::{BuiltinSkill, BuiltinSkillSource};
use crate::services::codex_stream::StreamParser;
use crate::services::model_catalog::{description_of, is_known_effort, CatalogModel};
use crate::services::process::{
    ask, command, first_line, locate, run_pausable, run_streaming, run_with_timeout, Deadline,
    RunError, INTERRUPT, TERMINATE,
};
use crate::services::provider::{
    LoginOutcome, McpTarget, Permission, ProviderCli, Session, TurnConfig, TurnEnd, TurnError,
};

/// How long a turn may stay silent: nothing is written while a command runs or it thinks.
const TURN_SILENCE: Duration = Duration::from_secs(30 * 60);
const LOGIN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const ANSWER_TIMEOUT: Duration = Duration::from_secs(20);

/// It sends the whole list at once today.
const MAX_MODEL_PAGES: usize = 5;

/// What keeps the sandbox closed, besides its mode. Nobody can answer the agent, so it must not ask
/// for what the sandbox forbids. The user's files and those of a repo they trust can't open it
/// either: a command that a rule allows runs outside, and a config can add folders and the network.
const SEALED: [&str; 7] = [
    "-c",
    "approval_policy=\"never\"",
    "--ignore-rules",
    "-c",
    "sandbox_workspace_write.writable_roots=[]",
    "-c",
    "sandbox_workspace_write.network_access=false",
];

/// What a version that doesn't know one of those flags says.
const UNKNOWN_FLAG: &str = "unexpected argument";

/// What the app asks of a turn beyond the basics: the to-do list, and to give up when there is no
/// network instead of trying forever. A version that doesn't know one of them refuses to start.
const EXTRAS: [&str; 4] = [
    "-c",
    "tools.update_plan.enabled=true",
    "--disable",
    "unbounded_connection_retries",
];

/// What it says then.
const UNKNOWN_EXTRA: [&str; 2] = ["Unknown feature flag", "unknown configuration field"];

/// What it says when the conversation to resume is gone.
const SESSION_GONE: &str = "no rollout found for thread id";

/// The current models, until it has said which ones it has.
pub fn fallback() -> Vec<CatalogModel> {
    [
        ("gpt-6.3-astra", "GPT-6.3-Astra"),
        ("gpt-6.2-sol", "GPT-6.2-Sol"),
        ("gpt-6.1-terra", "GPT-6.1-Terra"),
        ("gpt-6-luna", "GPT-6-Luna"),
    ]
    .map(|(id, name)| CatalogModel {
        id: id.into(),
        name: name.into(),
        description: None,
        efforts: None,
        overflow: false,
    })
    .into()
}

/// The `codex` command line tool.
pub struct CodexCli;

/// The skills it ships with are about Codex itself (its settings, making a skill), so they are not
/// offered.
impl BuiltinSkillSource for CodexCli {
    fn fetch(&self, _cwd: &Path) -> Option<Vec<BuiltinSkill>> {
        None
    }
}

impl CodexCli {
    fn locate(&self) -> Option<PathBuf> {
        locate(
            "codex",
            &[".local/bin", ".codex/packages/standalone/current/bin"],
        )
    }
}

impl ProviderCli for CodexCli {
    fn status(&self) -> ProviderStatus {
        let Some(bin) = self.locate() else {
            return ProviderState::NotInstalled.into();
        };
        let unusable = |why: &str| ProviderStatus {
            detail: Some(why.into()),
            ..ProviderState::LoggedOut.into()
        };
        // Outside of any project, as one can have a config of its own.
        let dir = Path::new("/");
        // It answers at once whether there is a sign-in, and like a turn it stops at a config it
        // can't read. The app server only warns about one.
        let mut cmd = command(&bin);
        cmd.args(["login", "status"]).current_dir(dir);
        let limit = Deadline::Total(ANSWER_TIMEOUT);
        let end = run_streaming(cmd, None, limit, &AtomicBool::new(false), TERMINATE, |_| {});
        let signed_in = match end {
            Ok(end) if end.success => true,
            Ok(end) => match error_line(&end.stderr) {
                Some(why) => return unusable(&why),
                None => false,
            },
            Err(RunError::Spawn(_)) => return ProviderState::NotInstalled.into(),
            Err(_) => return unusable("It took too long to answer."),
        };
        // Who it is, and whether it works without a sign-in. An older version can't say.
        let answer = app_server(&bin, dir, &[("account/read", json!({}))]);
        match answer.as_deref() {
            Some([account @ Value::Object(_)]) => account_status(account),
            _ if signed_in => ProviderState::Connected.into(),
            _ => ProviderState::LoggedOut.into(),
        }
    }

    /// Runs `codex login`, which opens the browser and waits for it to come back to a port of this
    /// Mac. A failure is told in its own words: the port may be taken, or the browser said no.
    fn login(&self, cancel: &AtomicBool) -> AppResult<LoginOutcome> {
        let bin = self
            .locate()
            .ok_or_else(|| AppError::InvalidInput("Codex isn't installed".into()))?;
        let mut cmd = command(&bin);
        cmd.arg("login");
        let limit = Deadline::Total(LOGIN_TIMEOUT);
        match run_streaming(cmd, None, limit, cancel, INTERRUPT, |_| {}) {
            Ok(end) if end.success => Ok(LoginOutcome::Connected),
            Ok(end) => Err(AppError::Network(printed_error(&end.stderr))),
            Err(RunError::Cancelled) => Ok(LoginOutcome::Cancelled),
            Err(RunError::TimedOut) => Ok(LoginOutcome::Expired),
            Err(RunError::Spawn(e)) => Err(AppError::internal(e)),
        }
    }

    /// Signs out and removes the saved credentials. How it ended shows in the status.
    fn logout(&self) -> AppResult<()> {
        if let Some(bin) = self.locate() {
            let mut cmd = command(&bin);
            cmd.arg("logout");
            let _ = run_with_timeout(cmd, None, ANSWER_TIMEOUT);
        }
        Ok(())
    }

    /// It lists them signed out too.
    fn models(&self, dir: &Path) -> Option<Vec<CatalogModel>> {
        let bin = self.locate()?;
        let mut models = Vec::new();
        let mut cursor = Value::Null;
        for _ in 0..MAX_MODEL_PAGES {
            let page = [("model/list", json!({ "cursor": cursor }))];
            let page = app_server(&bin, dir, &page)?.pop()?;
            models.extend(page["data"].as_array()?.iter().filter_map(listed_model));
            cursor = page["nextCursor"].clone();
            if cursor.is_null() {
                break;
            }
        }
        Some(models)
    }

    fn plan_usage(&self, dir: &Path) -> Option<PlanUsage> {
        let asked = [
            ("account/read", json!({})),
            ("account/rateLimits/read", Value::Null),
        ];
        let answers = app_server(&self.locate()?, dir, &asked)?;
        plan_limits(&answers[0]["account"], &answers[1]["rateLimits"])
    }

    /// The agent works in a sandbox: it reads the whole disk, writes only in `cwd` and the temporary
    /// folders if it may edit, and has no network. That already covers `extra_dirs`, which a flag
    /// would make writable. Full access has no sandbox.
    fn run_turn(
        &self,
        cwd: &Path,
        mut config: TurnConfig<'_>,
        prompt: &str,
        on_event: &mut dyn FnMut(TurnEvent),
    ) -> TurnEnd {
        let Some(bin) = self.locate() else {
            return TurnEnd::failed(TurnError::NotInstalled);
        };
        let mut extras = true;
        loop {
            let end = run_once(&bin, cwd, config, extras, prompt, on_event);
            // One that got to open its conversation may have done some work already.
            let (Err(TurnError::Failed(why)), None) = (&end.answer, &end.session) else {
                return end;
            };
            if config.session.is_some() && why.contains(SESSION_GONE) {
                config.session = None;
            } else if extras && UNKNOWN_EXTRA.iter().any(|it| why.contains(it)) {
                extras = false;
            } else if why.contains(UNKNOWN_FLAG) {
                // Never without it: the agent could do more than the thread allows.
                let why = "this version is too old. Update it, then try again.";
                return TurnEnd::failed(TurnError::Failed(why.into()));
            } else {
                return end;
            }
        }
    }
}

/// The servers of a turn, next to those of the user's own config. They are extras too: an older
/// version doesn't know every key.
fn mcp_args(mcp: &[McpTarget], permission: Permission) -> Vec<String> {
    if mcp.is_empty() {
        return Vec::new();
    }
    // `approve` would run any tool, in a read-only sandbox too. With `writes` it asks for those not
    // marked as read-only, which nobody can answer, so they are refused.
    let approval = match permission {
        Permission::ReadOnly => "writes",
        Permission::Edit | Permission::EditShell | Permission::Full => "approve",
    };
    // A server that takes over a second to start is left out otherwise.
    let mut args = vec!["-c".into(), "mcp_optional_startup_grace_ms=5000".into()];
    let mut set = |server: &McpTarget, key: &str, value: &str| {
        // A JSON string is a TOML one too.
        let value = Value::from(value);
        args.extend(["-c".into(), format!("mcp_servers.{}.{key}={value}", server.name)]);
    };
    for server in mcp {
        set(server, "url", &server.url);
        set(server, "default_tools_approval_mode", approval);
        if let Some(headers) = &server.headers {
            set(server, "http_headers_helper", headers);
        }
    }
    args
}

fn run_once(
    bin: &Path,
    cwd: &Path,
    config: TurnConfig<'_>,
    extras: bool,
    prompt: &str,
    on_event: &mut dyn FnMut(TurnEvent),
) -> TurnEnd {
    let mut cmd = command(bin);
    cmd.current_dir(cwd)
        .args(["exec", "--json", "--skip-git-repo-check"]);
    let sandbox = match config.permission {
        Permission::ReadOnly => Some("read-only"),
        // It has no list of allowed commands, so the two are the same: any command, in the sandbox.
        Permission::Edit | Permission::EditShell => Some("workspace-write"),
        Permission::Full => None,
    };
    match sandbox {
        Some(mode) => cmd.args(["--sandbox", mode]).args(SEALED),
        None => cmd.arg("--dangerously-bypass-approvals-and-sandbox"),
    };
    if extras {
        cmd.args(EXTRAS)
            .args(mcp_args(config.mcp, config.permission));
    }
    cmd.args(["-m", config.model]);
    if let Some(effort) = config.effort {
        cmd.arg("-c")
            .arg(format!("model_reasoning_effort=\"{effort}\""));
    }
    // Last, as it doesn't take all of the flags above.
    if let Some(session) = config.session {
        cmd.args(["resume", &session.id]);
    }
    cmd.arg("-");

    let mut parser = StreamParser::new(cwd);
    let limit = Deadline::Silence(TURN_SILENCE);
    let run = run_pausable(
        cmd,
        Some(prompt),
        limit,
        config.cancel,
        config.pause,
        INTERRUPT,
        |line| {
            parser.feed(line).into_iter().for_each(&mut *on_event);
        },
    );
    let StreamParser {
        session_id,
        answer,
        failure,
        tokens,
        ..
    } = parser;
    let answer = match run {
        Ok(end) if end.success => Ok(answer),
        Ok(end) => Err(TurnError::Failed(
            failure.unwrap_or_else(|| printed_error(&end.stderr)),
        )),
        Err(e) => Err(e.into()),
    };
    // It counts the whole conversation, and a turn that doesn't finish says nothing: the next one's
    // difference has its tokens too.
    let before = config.session.map_or(Some(0), |s| s.tokens);
    let spent = match (before, tokens) {
        // Less than before: it starts over when the conversation outgrows the model's context.
        (Some(before), Some(total)) => total.checked_sub(before).unwrap_or(total),
        // Not known, so the next turn is the first one that can be counted.
        _ => 0,
    };
    TurnEnd {
        answer,
        session: session_id.map(|id| Session {
            id,
            tokens: tokens.or(before),
        }),
        usage: vec![ModelUsage {
            model: config.model.to_string(),
            provider: Provider::OpenAi,
            tokens: spent,
        }],
        note: None,
    }
}

/// Asks `codex app-server` all of `requests` in one short run and returns their results in order,
/// `Null` for one it refused. `None` when it doesn't answer.
fn app_server(bin: &Path, dir: &Path, requests: &[(&str, Value)]) -> Option<Vec<Value>> {
    let version = env!("CARGO_PKG_VERSION");
    let client = json!({"name": "tiny-coder", "title": "Tiny Coder", "version": version});
    let hello = json!({"id": "hello", "method": "initialize", "params": {"clientInfo": client}});
    let mut input = format!("{hello}\n{}\n", json!({"method": "initialized"}));
    for (id, (method, params)) in requests.iter().enumerate() {
        let request = json!({"id": id, "method": method, "params": params});
        input.push_str(&format!("{request}\n"));
    }
    let mut results: Vec<Option<Value>> = vec![None; requests.len()];
    let mut cmd = command(bin);
    cmd.arg("app-server").current_dir(dir);
    // It leaves without answering when its stdin closes.
    ask(cmd, &input, true, ANSWER_TIMEOUT, |line| {
        let answer: Value = serde_json::from_str(line).ok()?;
        // Those that have a method are its own requests.
        let id = answer["id"]
            .as_u64()
            .filter(|_| answer["method"].is_null())?;
        *results.get_mut(id as usize)? = Some(answer["result"].clone());
        let done = results.iter().all(Option::is_some);
        done.then(|| mem::take(&mut results).into_iter().flatten().collect())
    })
}

/// Reads what `account/read` says.
fn account_status(answer: &Value) -> ProviderStatus {
    let account = &answer["account"];
    let connected = |name: Option<&str>, signed_in| ProviderStatus {
        account: name.map(String::from),
        signed_in,
        ..ProviderState::Connected.into()
    };
    // A cloud's credentials are the user's, unless they were given to Codex.
    let managed = account["usesCodexManagedCredentials"] == true;
    match account["type"].as_str() {
        Some("chatgpt") => ProviderStatus {
            plan: plan_name(&account["planType"]),
            ..connected(account["email"].as_str(), true)
        },
        Some("apiKey") => connected(Some("API key"), true),
        Some("amazonBedrock") => connected(Some("Amazon Bedrock"), managed),
        Some("gcp") => connected(Some("Google Cloud"), managed),
        Some(_) => connected(None, true),
        // One set up in the user's config, which needs no account of OpenAI's.
        None if answer["requiresOpenaiAuth"] == false => {
            connected(Some("Your own model provider"), false)
        }
        None => ProviderState::LoggedOut.into(),
    }
}

/// A plan as Codex itself shows it. `None` for one that isn't known here.
fn plan_name(id: &Value) -> Option<String> {
    let name = match id.as_str()? {
        "free" => "Free",
        "go" => "Go",
        "plus" => "Plus",
        "prolite" => "Pro 100",
        "pro" => "Pro 200",
        "promax" => "Pro 500",
        "team" | "self_serve_business_usage_based" => "Business",
        "self_serve_business_prolite" => "Business Premium",
        "business" | "enterprise" | "enterprise_cbp_usage_based" | "ent26" => "Enterprise",
        "edu" => "Edu",
        "edu_plus" => "Edu Plus",
        "edu_pro" => "Edu Pro",
        _ => return None,
    };
    Some(name.into())
}

/// One entry of `model/list`. `None` for one it doesn't offer.
fn listed_model(entry: &Value) -> Option<CatalogModel> {
    if entry["hidden"] == true {
        return None;
    }
    let efforts = entry["supportedReasoningEfforts"].as_array().map(|levels| {
        levels
            .iter()
            .filter_map(|level| level["reasoningEffort"].as_str())
            .filter(|level| is_known_effort(level))
            .map(String::from)
            .collect()
    });
    Some(CatalogModel {
        id: entry["model"].as_str()?.into(),
        name: entry["displayName"].as_str()?.into(),
        description: description_of(&entry["description"]),
        efforts,
        // An older one names the model that took its place.
        overflow: !entry["upgrade"].is_null(),
    })
}

/// The limits of a ChatGPT plan, the only account that has them. `None` when it can't say.
fn plan_limits(account: &Value, limits: &Value) -> Option<PlanUsage> {
    if account["type"] != "chatgpt" {
        return Some(PlanUsage::default());
    }
    if !limits.is_object() {
        return None;
    }
    let short = plan_limit(&limits["primary"], PlanLimitKind::Session);
    let long = plan_limit(&limits["secondary"], PlanLimitKind::Weekly);
    Some(PlanUsage {
        plan: plan_name(&account["planType"]),
        limits: short.into_iter().chain(long).collect(),
        models: Vec::new(),
    })
}

/// One of the two limits. `usual` is what it is when it doesn't say how long it lasts.
fn plan_limit(limit: &Value, usual: PlanLimitKind) -> Option<PlanLimit> {
    const DAY: u64 = 24 * 60;
    let kind = match limit["windowDurationMins"].as_u64() {
        None => usual,
        Some(..=DAY) => PlanLimitKind::Session,
        Some(minutes) => match (minutes + DAY / 2) / DAY {
            7 => PlanLimitKind::Weekly,
            days => PlanLimitKind::Days(days),
        },
    };
    let resets_at = limit["resetsAt"].as_i64();
    let resets_at = resets_at.and_then(|at| OffsetDateTime::from_unix_timestamp(at).ok());
    Some(PlanLimit {
        kind,
        model: None,
        percent: limit["usedPercent"].as_f64()?.clamp(0.0, 100.0),
        resets_at: resets_at.and_then(|at| at.format(&Rfc3339).ok()),
    })
}

/// The last error it printed, as there are log lines and notices too.
fn error_line(stderr: &str) -> Option<String> {
    let lines: Vec<&str> = stderr.lines().map(str::trim).collect();
    let is_error = |line: &&str| line.to_lowercase().starts_with("error");
    let at = lines.iter().rposition(is_error)?;
    let error = lines[at];
    Some(match lines.get(at + 1) {
        // "Error loading config.toml:"
        Some(why) if error.ends_with(':') => format!("{error} {why}"),
        _ => error.into(),
    })
}

/// Why it ended, from what it printed.
fn printed_error(stderr: &str) -> String {
    let last = || stderr.lines().rev().find(|line| !line.trim().is_empty());
    let error = error_line(stderr).or_else(|| last().map(String::from));
    let error = error.unwrap_or_default();
    first_line(error.strip_prefix("Error: ").unwrap_or(&error))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_listed_model_keeps_the_description_the_cli_gives() {
        let mut entry =
            json!({"model": "m", "displayName": "M", "description": "Fast", "upgrade": null});
        let described = |entry: &Value| listed_model(entry).expect("a model").description;
        assert_eq!(described(&entry).as_deref(), Some("Fast"));
        entry["description"] = json!(" ");
        assert_eq!(described(&entry), None);
    }
}
