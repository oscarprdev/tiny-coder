//! Talks to the user's local Cursor CLI (`cursor-agent`): finds it, signs in through the browser,
//! lists its models and runs one chat turn. It has no flag for what a turn may do, only permission
//! rules in its config folder, so each turn has a config folder of the app's own. Plain Rust, no
//! Tauri types.

use std::collections::hash_map::DefaultHasher;
use std::collections::HashSet;
use std::hash::{Hash, Hasher};
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use std::time::Duration;
use std::{fs, io};

use serde_json::{json, Map, Value};

use crate::error::{AppError, AppResult};
use crate::models::{ModelUsage, Provider, ProviderState, ProviderStatus, TurnEvent};
use crate::services::builtin_skills::{BuiltinSkill, BuiltinSkillSource};
use crate::services::cursor_stream::StreamParser;
use crate::services::git;
use crate::services::model_catalog::CatalogModel;
use crate::services::process::{
    command, first_line, locate, run_streaming, run_with_timeout, Deadline, RunError, INTERRUPT,
};
use crate::services::provider::{
    LoginOutcome, Permission, ProviderCli, Session, TurnConfig, TurnEnd, TurnError,
};

/// How long a turn may stay silent: nothing is written while it thinks or waits.
const TURN_SILENCE: Duration = Duration::from_secs(30 * 60);
const LOGIN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const ANSWER_TIMEOUT: Duration = Duration::from_secs(20);

const GROK_BUILD: &str = "The app doesn't support Grok Build.";

/// What the thread says when its conversation is left behind for a lower level.
const FULL_CHAT: &str = "Cursor started a new conversation: one that has had full access keeps it.";

const READ_ONLY_DENIED: [&str; 4] = ["Write(**)", "Shell(*)", "Mcp(*:*)", "WebFetch(*)"];

/// Without Full access: no commands, and no writing where settings and git hooks are.
const EDIT_DENIED: [&str; 8] = [
    "Shell(*)",
    "Mcp(*:*)",
    "WebFetch(*)",
    "Write(~/.cursor/**)",
    "Write(**/.git)",
    "Write(**/.git/**)",
    "Write(**/.cursor/*.json)",
    "Write(**/.claude/*.json)",
];

/// Files of the home folder that lead to running code, or hold keys. A repo's
/// `.claude/settings.json` can allow writes outside its folder, and a deny rule wins over that.
const HOME_DENIED: [&str; 14] = [
    "Write(~/.zshrc)",
    "Write(~/.zshenv)",
    "Write(~/.zprofile)",
    "Write(~/.zlogin)",
    "Write(~/.bashrc)",
    "Write(~/.bash_profile)",
    "Write(~/.bash_login)",
    "Write(~/.profile)",
    "Write(~/.ssh/**)",
    "Write(~/Library/LaunchAgents/**)",
    "Write(~/.gitconfig)",
    "Write(~/.config/**)",
    // Where `cursor-agent` itself is installed, and other commands.
    "Write(~/.local/bin/**)",
    "Write(~/.local/share/cursor-agent/**)",
];

const CONFIG_FILE: &str = "cli-config.json";

/// What the list has until it has said which models there are: it needs a sign-in for that.
pub fn fallback() -> Vec<CatalogModel> {
    vec![model("auto", "Auto", false)]
}

fn model(id: &str, name: &str, overflow: bool) -> CatalogModel {
    CatalogModel {
        id: id.into(),
        name: name.into(),
        description: None,
        // Its CLI has no flag for the effort.
        efforts: Some(Vec::new()),
        overflow,
    }
}

/// The config folder of one turn, gone with it. The chats it links to stay.
struct TurnDir(PathBuf);

impl Drop for TurnDir {
    fn drop(&mut self) {
        // It does not follow the link.
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// The `cursor-agent` command line tool. Its other name, `agent`, may be another's.
pub struct CursorCli {
    /// The app's own folder for it: the configs of the turns running, its data and its chats.
    home: PathBuf,
    /// The versions and configs it has been seen to take as written.
    checked: Mutex<HashSet<u64>>,
}

/// It does not tell which skills it ships with.
impl BuiltinSkillSource for CursorCli {
    fn fetch(&self, _cwd: &Path) -> Option<Vec<BuiltinSkill>> {
        None
    }
}

/// Why the `cursor-agent` found can't be used.
enum Unusable {
    NotInstalled,
    Why(&'static str),
}

impl CursorCli {
    pub fn new(home: PathBuf) -> Self {
        Self {
            home,
            checked: Mutex::new(HashSet::new()),
        }
    }

    fn locate(&self) -> Option<PathBuf> {
        locate("cursor-agent", &[".local/bin"])
    }

    /// The config folder of a turn, written afresh. Fails when the CLI would not keep its rules.
    fn prepare(
        &self,
        bin: &Path,
        version: &str,
        cwd: &Path,
        permission: Permission,
        cancel: &AtomicBool,
    ) -> Result<TurnDir, TurnError> {
        let user = user_config_dir().map(|dir| read_json(&dir.join(CONFIG_FILE)));
        let user = user.unwrap_or_default();
        let mut denied = denied(permission, &user, cwd).map_err(TurnError::Failed)?;
        let failed =
            |e: io::Error| TurnError::Failed(format!("its settings could not be written: {e}"));
        // A repo's allow rule must not let an Edit turn write into the config of another.
        if matches!(permission, Permission::Edit | Permission::EditShell) {
            let configs = self.home.join("config");
            fs::create_dir_all(&configs).map_err(failed)?;
            denied.extend(under(&configs).map_err(TurnError::Failed)?);
        }
        let content = format!("{:#}", config(&user, &denied));
        let turn = self.turn_dir(permission, &content).map_err(failed)?;
        let dir = &turn.0;

        let mut key = DefaultHasher::new();
        (version, &content).hash(&mut key);
        let key = key.finish();
        // A poisoned lock still holds a whole set.
        let checked = || self.checked.lock().unwrap_or_else(|e| e.into_inner());
        if checked().contains(&key) {
            return Ok(turn);
        }
        // It replaces a config it doesn't take with its defaults, without a word: ask it to read
        // this one, then see what is left of it.
        let mut cmd = self.in_config(bin, dir);
        cmd.args(["status", "--format", "json", "--disable-project-configs"])
            .current_dir("/");
        let limit = Deadline::Total(ANSWER_TIMEOUT);
        let end = run_streaming(cmd, None, limit, cancel, INTERRUPT, |_| {})?;
        if !end.success {
            return Err(TurnError::Failed(reason(&end.stderr)));
        }
        if !kept(&read_json(&dir.join(CONFIG_FILE)), &denied) {
            return Err(TurnError::Failed(
                "it did not keep the rules of this permission level, so nothing ran.".into(),
            ));
        }
        checked().insert(key);
        Ok(turn)
    }

    /// A config folder no other turn has, so none can change what this one runs with. Its chats
    /// are a link to the shared ones, so a thread resumes from the next turn's folder.
    fn turn_dir(&self, permission: Permission, content: &str) -> io::Result<TurnDir> {
        let chats = self.chats(permission);
        fs::create_dir_all(&chats)?;
        let turn = TurnDir(
            self.home
                .join("config")
                .join(uuid::Uuid::new_v4().to_string()),
        );
        fs::create_dir_all(&turn.0)?;
        symlink(chats, turn.0.join("chats"))?;
        fs::write(turn.0.join(CONFIG_FILE), content)?;
        Ok(turn)
    }

    fn in_config(&self, bin: &Path, config: &Path) -> Command {
        let mut cmd = command(bin);
        cmd.env("CURSOR_CONFIG_DIR", config)
            .env("CURSOR_DATA_DIR", self.home.join("data"));
        cmd
    }

    /// Where the conversations of a level are kept. One that ran with full access keeps some of
    /// it, so those are apart and no lower level sees them.
    fn chats(&self, permission: Permission) -> PathBuf {
        self.home.join(match permission {
            Permission::Full => "chats-full",
            _ => "chats",
        })
    }

    /// The conversation a turn goes on with, and what to tell the thread when it can't be the
    /// one it had. An id it doesn't have would open an empty chat without saying so.
    fn resume<'a>(
        &self,
        permission: Permission,
        session: Option<&'a Session>,
    ) -> io::Result<(Option<&'a str>, Option<&'static str>)> {
        let Some(id) = session.map(|s| s.id.as_str()) else {
            return Ok((None, None));
        };
        let chats = self.chats(permission);
        if chat_dir(&chats, id).is_some() {
            return Ok((Some(id), None));
        }
        let full = self.chats(Permission::Full);
        if permission != Permission::Full {
            return Ok((None, chat_dir(&full, id).map(|_| FULL_CHAT)));
        }
        // Raised: the conversation goes to the full ones for good, before it runs.
        let Some(found) = chat_dir(&self.chats(Permission::Edit), id) else {
            return Ok((None, None));
        };
        let Some(folder) = found.parent().and_then(Path::file_name) else {
            return Ok((None, None));
        };
        fs::create_dir_all(full.join(folder))?;
        fs::rename(&found, full.join(folder).join(id))?;
        Ok((Some(id), None))
    }
}

impl ProviderCli for CursorCli {
    fn status(&self) -> ProviderStatus {
        let Some(bin) = self.locate() else {
            return ProviderState::NotInstalled.into();
        };
        if let Err(unusable) = version(&bin) {
            // Not installed, as far as the app goes: there is nothing to sign in to.
            return ProviderStatus {
                detail: match unusable {
                    Unusable::NotInstalled => None,
                    Unusable::Why(why) => Some(why.into()),
                },
                ..ProviderState::NotInstalled.into()
            };
        }
        // A key in the environment is the user's: there is no sign-in to end.
        if std::env::var_os("CURSOR_API_KEY").is_some_and(|key| !key.is_empty()) {
            return ProviderStatus {
                account: Some("API key".into()),
                ..ProviderState::Connected.into()
            };
        }
        let unusable = |why: &str| ProviderStatus {
            detail: Some(why.into()),
            ..ProviderState::LoggedOut.into()
        };
        let mut cmd = command(&bin);
        // Outside of any project, as one can have a config of its own.
        cmd.args(["status", "--format", "json", "--disable-project-configs"])
            .current_dir("/");
        match run_with_timeout(cmd, None, ANSWER_TIMEOUT) {
            Ok(out) => match serde_json::from_str(out.trim()) {
                Ok(answer) => account_status(&answer),
                Err(_) => unusable("It couldn't say who is signed in."),
            },
            Err(RunError::Spawn(_)) => ProviderState::NotInstalled.into(),
            Err(_) => unusable("It took too long to answer."),
        }
    }

    /// Runs `cursor-agent login`, which opens the browser and waits for it.
    fn login(&self, cancel: &AtomicBool) -> AppResult<LoginOutcome> {
        let missing = || AppError::InvalidInput("Cursor's CLI isn't installed".into());
        let bin = self.locate().ok_or_else(missing)?;
        version(&bin).map_err(|unusable| match unusable {
            Unusable::NotInstalled => missing(),
            Unusable::Why(why) => AppError::InvalidInput(why.into()),
        })?;
        let mut cmd = command(&bin);
        cmd.arg("login").current_dir("/");
        let limit = Deadline::Total(LOGIN_TIMEOUT);
        let mut said = String::new();
        let end = run_streaming(cmd, None, limit, cancel, INTERRUPT, |line| {
            said.push_str(line)
        });
        match end {
            Ok(end) if end.success => Ok(LoginOutcome::Connected),
            Ok(end) if end.stderr.trim().is_empty() => Err(AppError::Network(reason(&said))),
            Ok(end) => Err(AppError::Network(reason(&end.stderr))),
            Err(RunError::Cancelled) => Ok(LoginOutcome::Cancelled),
            Err(RunError::TimedOut) => Ok(LoginOutcome::Expired),
            Err(RunError::Spawn(e)) => Err(AppError::internal(e)),
        }
    }

    /// Signs out, and drops the app's configs, which name the account.
    fn logout(&self) -> AppResult<()> {
        if let Some(bin) = self.locate().filter(|bin| version(bin).is_ok()) {
            let mut cmd = command(&bin);
            cmd.arg("logout").current_dir("/");
            let _ = run_with_timeout(cmd, None, ANSWER_TIMEOUT);
        }
        match fs::remove_dir_all(self.home.join("config")) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }

    fn models(&self, dir: &Path) -> Option<Vec<CatalogModel>> {
        let bin = self.locate()?;
        version(&bin).ok()?;
        let mut cmd = command(&bin);
        cmd.args(["models", "--disable-project-configs"])
            .current_dir(dir);
        listed_models(&run_with_timeout(cmd, None, ANSWER_TIMEOUT).ok()?)
    }

    /// Below Full access it edits the files of `cwd` and runs nothing. It reads `extra_dirs`
    /// without being told, and a flag for them would make them writable.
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
        let version = match version(&bin) {
            Ok(version) => version,
            Err(Unusable::NotInstalled) => return TurnEnd::failed(TurnError::NotInstalled),
            Err(Unusable::Why(why)) => return TurnEnd::failed(TurnError::Failed(why.into())),
        };
        let dir = match self.prepare(&bin, &version, cwd, config.permission, config.cancel) {
            Ok(dir) => dir,
            Err(e) => return TurnEnd::failed(e),
        };
        let (resume, note) = match self.resume(config.permission, config.session) {
            Ok(resume) => resume,
            Err(e) => {
                let why = format!("its conversation could not be moved: {e}");
                return TurnEnd::failed(TurnError::Failed(why));
            }
        };

        let mut cmd = self.in_config(&bin, &dir.0);
        cmd.current_dir(cwd).args([
            "-p",
            "--output-format",
            "stream-json",
            "--stream-partial-output",
            "--trust",
            "--disable-project-configs",
            "--disable-auto-update",
            // Without it a resumed conversation goes back to its own.
            "--model",
            config.model,
        ]);
        if let Some(id) = resume {
            cmd.args(["--resume", id]);
        }
        if config.permission == Permission::Full {
            cmd.arg("--force");
        }

        let mut parser = StreamParser::new(cwd);
        let limit = Deadline::Silence(TURN_SILENCE);
        let run = run_streaming(cmd, Some(prompt), limit, config.cancel, INTERRUPT, |line| {
            parser.feed(line).into_iter().for_each(&mut *on_event);
        });
        let answer = match (run, parser.answer.take()) {
            (Err(e), _) => Err(e.into()),
            (Ok(_), Some(answer)) => Ok(answer),
            // It says nothing on stdout when it fails, whatever it exits with.
            (Ok(end), None) => Err(TurnError::Failed(reason(&end.stderr))),
        };
        let session = parser.session_id.take().map(Session::from);
        // Nothing to tell about a new conversation that never started.
        let note = note.filter(|_| session.is_some());
        TurnEnd {
            answer,
            session,
            usage: vec![ModelUsage {
                model: config.model.to_string(),
                provider: Provider::Cursor,
                tokens: parser.tokens,
            }],
            note,
        }
    }
}

/// What `--version` says, when it is Cursor's: a date, `2026.12.15-99da7c2`. Grok Build has been
/// installed under the same name, and takes none of the same flags.
fn version(bin: &Path) -> Result<String, Unusable> {
    let mut cmd = command(bin);
    cmd.arg("--version").current_dir("/");
    let out = run_with_timeout(cmd, None, ANSWER_TIMEOUT).map_err(|e| match e {
        RunError::Spawn(_) => Unusable::NotInstalled,
        _ => Unusable::Why("It took too long to answer."),
    })?;
    let line = out.trim();
    if is_cursor_version(line) {
        Ok(line.to_string())
    } else if line.to_lowercase().contains("grok") {
        Err(Unusable::Why(GROK_BUILD))
    } else {
        Err(Unusable::Why(
            "This cursor-agent isn't one the app supports.",
        ))
    }
}

fn is_cursor_version(line: &str) -> bool {
    let date = line.as_bytes();
    date.len() >= 10
        && date[..10].iter().enumerate().all(|(at, c)| match at {
            4 | 7 => *c == b'.',
            _ => c.is_ascii_digit(),
        })
}

/// Reads what `status --format json` says.
fn account_status(answer: &Value) -> ProviderStatus {
    if answer["isAuthenticated"] != true {
        return ProviderState::LoggedOut.into();
    }
    let info = &answer["userInfo"];
    let who = [&info["email"], &info["teamName"]];
    let who: Vec<&str> = who
        .iter()
        .filter_map(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .collect();
    ProviderStatus {
        account: (!who.is_empty()).then(|| who.join(" · ")),
        signed_in: true,
        ..ProviderState::Connected.into()
    }
}

/// Reads `models`: `<id> - <Name> (current, default)` per line between "Available models" and
/// "Tip:". `None` when that is not what it printed.
fn listed_models(out: &str) -> Option<Vec<CatalogModel>> {
    let out = plain(out);
    let mut lines = out.lines().map(str::trim);
    lines.find(|line| *line == "Available models")?;
    let mut models: Vec<CatalogModel> = lines
        .take_while(|line| !line.starts_with("Tip:"))
        .filter_map(|line| {
            let (id, mut name) = line.split_once(" - ").unwrap_or((line, line));
            if id.is_empty() || id.contains(' ') {
                return None;
            }
            let mut marked = false;
            if let Some((before, tags)) = name.strip_suffix(')').and_then(|n| n.rsplit_once(" (")) {
                if tags
                    .split(", ")
                    .all(|tag| matches!(tag, "current" | "default"))
                {
                    (name, marked) = (before, true);
                }
            }
            // On by default: Auto, the current and default ones and Cursor's own.
            let offered = marked || id == "auto" || id.starts_with("composer");
            Some(model(id, name, !offered))
        })
        .collect();
    if models.is_empty() {
        return None;
    }
    if !models.iter().any(|m| m.id == "auto") {
        models.splice(0..0, fallback());
    }
    Some(models)
}

/// Where the CLI keeps its own config.
fn user_config_dir() -> Option<PathBuf> {
    let set = |name| std::env::var_os(name).filter(|v| !v.is_empty());
    let xdg = || set("XDG_CONFIG_HOME").map(|dir| PathBuf::from(dir).join("cursor"));
    let home = || set("HOME").map(|dir| PathBuf::from(dir).join(".cursor"));
    set("CURSOR_CONFIG_DIR")
        .map(PathBuf::from)
        .or_else(xdg)
        .or_else(home)
}

/// `Null` for a file that isn't there or isn't JSON.
fn read_json(file: &Path) -> Value {
    let raw = fs::read(file).ok();
    raw.and_then(|raw| serde_json::from_slice(&raw).ok())
        .unwrap_or_default()
}

/// The rules against writing anywhere under `folder`, by the path given and by the one it leads
/// to: the CLI compares both the path asked for and the real one.
fn under(folder: &Path) -> Result<Vec<String>, String> {
    let real = folder.canonicalize().ok();
    let mut rules = Vec::new();
    for path in [Some(folder), real.as_deref()].into_iter().flatten() {
        // A rule that is not one line of text is dropped without a word.
        let breaks = ['\n', '\r', '\u{2028}', '\u{2029}', '\u{fffd}'];
        let path = path.to_str().filter(|path| !path.contains(breaks));
        let path =
            path.ok_or_else(|| format!("no rule can name the folder {}.", folder.display()))?;
        rules.push(format!("Write({path}/**)"));
    }
    rules.dedup();
    Ok(rules)
}

/// The rules that keep a turn out of the repository's other checkouts, which the CLI takes for
/// part of its folder. One that holds `cwd`, or is inside it, is left alone.
fn other_worktrees(cwd: &Path) -> Result<Vec<String>, String> {
    let failed = |e: AppError| {
        format!("the repository's worktrees could not be listed, so nothing ran: {e}")
    };
    let cwd = cwd.canonicalize().map_err(|e| failed(e.into()))?;
    let mut rules = Vec::new();
    for worktree in git::worktrees(&cwd).map_err(failed)? {
        let real = worktree.canonicalize().unwrap_or_else(|_| worktree.clone());
        if !cwd.starts_with(&real) && !real.starts_with(&cwd) {
            rules.extend(under(&worktree)?);
        }
    }
    Ok(rules)
}

/// Every rule a turn in `cwd` is denied: the level's, and below Full access and at it alike the
/// ones the user and the repo already had.
fn denied(permission: Permission, user: &Value, cwd: &Path) -> Result<Vec<String>, String> {
    let level: Vec<&str> = match permission {
        Permission::ReadOnly => READ_ONLY_DENIED.to_vec(),
        Permission::Edit | Permission::EditShell => {
            EDIT_DENIED.iter().chain(&HOME_DENIED).copied().collect()
        }
        Permission::Full => Vec::new(),
    };
    let mut denied: Vec<String> = level.into_iter().map(String::from).collect();
    if matches!(permission, Permission::Edit | Permission::EditShell) {
        denied.extend(other_worktrees(cwd)?);
    }
    let mut theirs = |config: &Value| {
        let rules = config["permissions"]["deny"].as_array();
        let rules = rules.into_iter().flatten().filter_map(Value::as_str);
        denied.extend(rules.map(String::from));
    };
    theirs(user);
    // The repo's own file is ignored, as its lists would replace these: keep what it forbids.
    let root = cwd.ancestors().find(|dir| dir.join(".git").exists());
    let root = root.unwrap_or(cwd);
    for dir in cwd.ancestors() {
        theirs(&read_json(&dir.join(".cursor/cli.json")));
        if dir == root {
            break;
        }
    }
    Ok(denied)
}

/// The config of a turn. Of the user's own only what says who they are and how to connect is
/// copied, and each value only if it has the type the CLI expects: one wrong value and it drops
/// the whole file, rules included.
fn config(user: &Value, denied: &[String]) -> Value {
    let mut config = json!({
        "version": 1,
        "editor": { "vimMode": false },
        "approvalMode": "allowlist",
        "autoAcceptWebSearch": false,
        "sandbox": { "mode": "disabled" },
        "permissions": { "allow": [], "deny": denied },
    });
    let copy = |from: &Value, keys: &[&str], fits: fn(&Value) -> bool| -> Map<String, Value> {
        keys.iter()
            .filter(|key| fits(&from[**key]))
            .map(|key| (key.to_string(), from[*key].clone()))
            .collect()
    };
    let mut account = copy(
        &user["authInfo"],
        &[
            "email",
            "displayName",
            "teamName",
            "authId",
            "organizationId",
        ],
        Value::is_string,
    );
    account.extend(copy(
        &user["authInfo"],
        &["teamId", "userId", "activeTeamId"],
        Value::is_number,
    ));
    let network = copy(&user["network"], &["useHttp1ForAgent"], Value::is_boolean);
    let attribution = copy(
        &user["attribution"],
        &["attributeCommitsToAgent", "attributePRsToAgent"],
        Value::is_boolean,
    );
    for (key, value) in [
        ("authInfo", account),
        ("network", network),
        ("attribution", attribution),
    ] {
        if !value.is_empty() {
            config[key] = value.into();
        }
    }
    if let Some(helper) = user["tokenCommand"].as_str().filter(|s| !s.is_empty()) {
        config["tokenCommand"] = helper.into();
    }
    config
}

/// Whether the rules are still there after the CLI read the config.
fn kept(config: &Value, denied: &[String]) -> bool {
    let rules = &config["permissions"];
    let has = |rule: &String| {
        let deny = rules["deny"].as_array();
        deny.is_some_and(|deny| deny.iter().any(|it| it.as_str() == Some(rule)))
    };
    config["approvalMode"] == "allowlist"
        && rules["allow"].as_array().is_some_and(Vec::is_empty)
        && denied.iter().all(has)
}

/// The folder of the conversation `id`: `<chats>/<a hash of its folder>/<id>`.
fn chat_dir(chats: &Path, id: &str) -> Option<PathBuf> {
    // It names a folder, so nothing else goes into a path.
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return None;
    }
    let mut folders = fs::read_dir(chats).ok()?.flatten();
    folders.find_map(|folder| {
        let chat = folder.path().join(id);
        chat.join("store.db").is_file().then_some(chat)
    })
}

/// Text without the terminal's colour codes.
fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
        } else if chars.next() == Some('[') {
            // A sequence ends at its first letter.
            chars.find(char::is_ascii_alphabetic);
        }
    }
    out
}

/// Why it ended, from what it printed.
fn reason(printed: &str) -> String {
    let printed = plain(printed);
    let lines = || printed.lines().rev().map(str::trim);
    let error = lines().find(|line| line.starts_with("Error"));
    let last = error.or_else(|| lines().find(|line| !line.is_empty()));
    let last = last.unwrap_or_default();
    first_line(last.strip_prefix("Error: ").unwrap_or(last))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::git::tests::Repo;

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tiny-coder-cursor-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("temp dir");
        dir
    }

    #[test]
    fn only_a_date_is_a_version_of_cursor() {
        assert!(is_cursor_version("2026.12.15-99da7c2"));
        assert!(!is_cursor_version("grok 1.4.0"));
        assert!(!is_cursor_version("2026-12-15"));
        assert!(!is_cursor_version(""));
    }

    #[test]
    fn lists_models_with_the_newer_ones_on() {
        let out = "Available models\n\nauto - Auto (default)\ncomposer-2 - Composer 2\n\
                   opus-5 - Opus 5\nsonnet-5 - Sonnet 5 (current)\n\nTip: use --model.\n";
        let models = listed_models(out).expect("a list");
        let read: Vec<(&str, &str, bool)> = models
            .iter()
            .map(|m| (m.id.as_str(), m.name.as_str(), m.overflow))
            .collect();
        assert_eq!(
            read,
            [
                ("auto", "Auto", false),
                ("composer-2", "Composer 2", false),
                ("opus-5", "Opus 5", true),
                ("sonnet-5", "Sonnet 5", false),
            ]
        );
        assert_eq!(listed_models("Not signed in"), None);
    }

    #[test]
    fn the_config_keeps_every_deny_rule_and_no_setting_of_the_wrong_type() {
        let repo = temp();
        fs::create_dir_all(repo.join(".git")).expect("git dir");
        fs::create_dir_all(repo.join("app/.cursor")).expect("config dir");
        let rules = r#"{"permissions":{"allow":["Shell(rm)"],"deny":["Read(.env)",7]}}"#;
        fs::write(repo.join("app/.cursor/cli.json"), rules).expect("written");
        let user = json!({
            "permissions": {"deny": ["Shell(sudo)"]},
            "authInfo": {"email": "a@b.co", "teamId": "7"},
            "network": {"useHttp1ForAgent": "yes"},
        });
        let denied = denied(Permission::ReadOnly, &user, &repo.join("app")).expect("rules");
        assert_eq!(denied[..4], READ_ONLY_DENIED);
        assert_eq!(denied[4..], ["Shell(sudo)", "Read(.env)"]);

        let config = config(&user, &denied);
        assert_eq!(config["permissions"]["allow"], json!([]));
        assert_eq!(config["authInfo"], json!({"email": "a@b.co"}));
        assert!(config.get("network").is_none());
        assert!(kept(&config, &denied));
        let replaced = json!({"approvalMode": "allowlist", "permissions": {"allow": ["Shell(ls)"], "deny": []}});
        assert!(!kept(&replaced, &denied));
        let _ = fs::remove_dir_all(repo);
    }

    #[test]
    fn a_full_access_chat_stays_out_of_the_lower_levels() {
        let home = temp();
        let cli = CursorCli::new(home.clone());
        fs::create_dir_all(home.join("chats/h/c-1")).expect("chat");
        fs::write(home.join("chats/h/c-1/store.db"), "").expect("store");
        let session = Session::from(String::from("c-1"));
        let resume = |level| cli.resume(level, Some(&session)).expect("resumed");

        assert_eq!(resume(Permission::Edit), (Some("c-1"), None));
        assert_eq!(resume(Permission::Full), (Some("c-1"), None));
        assert!(home.join("chats-full/h/c-1/store.db").is_file());
        assert_eq!(resume(Permission::Edit), (None, Some(FULL_CHAT)));
        assert_eq!(resume(Permission::Full), (Some("c-1"), None));
        assert_eq!(chat_dir(&home.join("chats-full"), "../h"), None);
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn edit_is_denied_the_other_worktrees_of_the_repository() {
        let repo = Repo::new();
        let main = repo.root();
        let other = main.with_file_name("other (1)");
        repo.git(&["worktree", "add", "-q", &other.to_string_lossy()]);
        fs::create_dir_all(main.join("app")).expect("subfolder");
        let denies = |level, cwd: &Path, folder: &Path| {
            let rule = format!("Write({}/**)", folder.display());
            denied(level, &Value::Null, cwd)
                .expect("rules")
                .contains(&rule)
        };

        for cwd in [main.clone(), main.join("app")] {
            assert!(denies(Permission::Edit, &cwd, &other));
            assert!(denies(Permission::EditShell, &cwd, &other));
            assert!(!denies(Permission::Edit, &cwd, &main));
        }
        assert!(denies(Permission::Edit, &other, &main));
        assert!(!denies(Permission::Edit, &other, &other));
        assert!(!denies(Permission::Full, &main, &other));
    }

    #[test]
    fn a_turn_is_refused_when_the_worktrees_cannot_be_listed() {
        let folder = temp();
        assert_eq!(other_worktrees(&folder), Ok(Vec::new()));
        fs::write(folder.join(".git"), "gitdir: /nowhere\n").expect("written");
        assert!(denied(Permission::Edit, &Value::Null, &folder).is_err());
        assert!(under(Path::new("/a\nb")).is_err());
        let _ = fs::remove_dir_all(folder);
    }

    #[test]
    fn each_turn_has_its_own_config_and_the_chats_outlive_it() {
        let home = temp();
        let cli = CursorCli::new(home.clone());
        let turn = || cli.turn_dir(Permission::Edit, "{}").expect("a folder");
        let (first, second) = (turn(), turn());
        assert_ne!(first.0, second.0);

        fs::write(first.0.join("chats/kept"), "").expect("written");
        let gone = first.0.clone();
        drop(first);
        assert!(!gone.exists());
        assert!(home.join("chats/kept").is_file());
        assert!(second.0.join("chats/kept").is_file());
        drop(second);
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn a_failure_is_the_error_it_printed() {
        let stderr = "\u{1b}[31mError: \u{1b}[0mNo such model\nbye\n";
        assert_eq!(reason(stderr), "No such model");
    }
}
