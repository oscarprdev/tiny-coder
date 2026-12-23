//! The user's own commands: saved as `custom-actions.json` in the app data dir, and run with the
//! user's shell in the open folder. Plain Rust, no Tauri types.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;

use crate::error::{AppError, AppResult};
use crate::models::{ActionEnd, CustomAction};
use crate::services::process::{plain, run_streaming, Deadline, RunError, INTERRUPT};
use crate::services::workspace::new_id;

/// How long an action may run.
pub const RUN_LIMIT: Duration = Duration::from_secs(10 * 60);
/// How long removing a folder waits for its actions: past what a stopped one gets to end.
pub const STOP_LIMIT: Duration = Duration::from_secs(6);

const MAX_TITLE_LEN: usize = 40;
const MAX_COMMAND_LEN: usize = 4000;
/// The most of an output line that an error shows.
const MAX_LINE_LEN: usize = 200;

/// The saved actions, in the order they were created.
pub struct CustomActionStore {
    file: PathBuf,
    actions: Mutex<Vec<CustomAction>>,
}

impl CustomActionStore {
    /// Loads the actions from `file`, starting with none when it does not exist yet.
    pub fn load(file: PathBuf) -> AppResult<Self> {
        let actions = match fs::read_to_string(&file) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|e| {
                log::error!("custom actions file is corrupt, starting over: {e}");
                Vec::new()
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e.into()),
        };
        Ok(Self {
            file,
            actions: Mutex::new(actions),
        })
    }

    fn lock(&self) -> MutexGuard<'_, Vec<CustomAction>> {
        // The list is only replaced whole, so a poisoned lock still holds a good one.
        self.actions.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn list(&self) -> Vec<CustomAction> {
        self.lock().clone()
    }

    pub fn get(&self, id: &str) -> AppResult<CustomAction> {
        let found = self.lock().iter().find(|a| a.id == id).cloned();
        found.ok_or_else(unknown)
    }

    /// Creates an action when there is no `id`, else changes that one.
    pub fn save(&self, id: Option<&str>, title: &str, command: &str) -> AppResult<CustomAction> {
        let mut actions = self.lock();
        let title = clean_title(title)?;
        let command = clean_command(command)?;
        let lower = title.to_lowercase();
        if actions
            .iter()
            .any(|a| Some(a.id.as_str()) != id && a.title.to_lowercase() == lower)
        {
            return Err(invalid("Another action has that title"));
        }
        let mut next = actions.clone();
        let action = CustomAction {
            id: id.map_or_else(new_id, str::to_string),
            title,
            command,
        };
        match id {
            Some(id) => *next.iter_mut().find(|a| a.id == id).ok_or_else(unknown)? = action.clone(),
            None => next.push(action.clone()),
        }
        write(&self.file, &next)?;
        *actions = next;
        Ok(action)
    }

    pub fn delete(&self, id: &str) -> AppResult<()> {
        let mut actions = self.lock();
        let mut next = actions.clone();
        next.retain(|a| a.id != id);
        if next.len() == actions.len() {
            return Err(unknown());
        }
        write(&self.file, &next)?;
        *actions = next;
        Ok(())
    }
}

/// Writes next to the file first, so a quit halfway never leaves half of it.
fn write(file: &Path, actions: &[CustomAction]) -> AppResult<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(actions)?)?;
    fs::rename(&tmp, file)?;
    Ok(())
}

fn invalid(message: &str) -> AppError {
    AppError::InvalidInput(message.into())
}

fn unknown() -> AppError {
    AppError::NotFound("That action no longer exists".into())
}

pub fn clean_title(title: &str) -> AppResult<String> {
    let title = title.trim();
    if title.is_empty() {
        Err(invalid("Enter a title"))
    } else if title.chars().any(char::is_control) {
        Err(invalid("Use one line for the title"))
    } else if title.chars().count() > MAX_TITLE_LEN {
        Err(invalid("Keep the title to 40 characters"))
    } else {
        Ok(title.to_string())
    }
}

fn clean_command(command: &str) -> AppResult<String> {
    let command = command.trim();
    if command.is_empty() {
        Err(invalid("Enter a command"))
    } else if command.contains('\0') {
        Err(invalid("The command can't have null characters"))
    } else if command.chars().count() > MAX_COMMAND_LEN {
        Err(invalid("Keep the command to 4000 characters"))
    } else {
        Ok(command.to_string())
    }
}

pub fn user_shell() -> PathBuf {
    std::env::var_os("SHELL")
        .filter(|shell| !shell.is_empty())
        .map_or_else(|| "/bin/zsh".into(), PathBuf::from)
}

/// A login shell, and for zsh and bash an interactive one, so the aliases and functions of the
/// user's rc files work. `+m` turns job control off: with it on, an interactive shell that is in a
/// background group of a terminal (as under `tauri dev`) is suspended and never ends. Other shells
/// don't share these flags.
fn shell_args(shell: &Path) -> &'static [&'static str] {
    match shell.file_name().and_then(|name| name.to_str()) {
        Some("zsh" | "bash") => &["+m", "-i", "-l", "-c"],
        _ => &["-l", "-c"],
    }
}

/// Runs `command` in `cwd` until it ends, `cancel` is set or `limit` passes. It gets no input.
pub fn run(
    shell: &Path,
    command: &str,
    cwd: &Path,
    cancel: &AtomicBool,
    limit: Duration,
) -> AppResult<ActionEnd> {
    if cancel.load(Ordering::SeqCst) {
        return Ok(ActionEnd::Stopped);
    }
    let mut cmd = Command::new(shell);
    cmd.args(shell_args(shell)).arg(command).current_dir(cwd);
    // Only the last line said is kept: it is all an error shows.
    let mut said = None;
    let limit = Deadline::Total(limit);
    let end = run_streaming(cmd, None, limit, cancel, INTERRUPT, |line| {
        if let Some(line) = last_line(line) {
            said = Some(line);
        }
    });
    match end {
        Ok(end) if end.success => Ok(ActionEnd::Finished),
        Ok(end) => Err(AppError::InvalidInput(
            last_line(&end.stderr)
                .or(said)
                .unwrap_or_else(|| match end.code {
                    Some(code) => format!("Exited with code {code}"),
                    None => "It was killed".into(),
                }),
        )),
        Err(RunError::Cancelled) => Ok(ActionEnd::Stopped),
        Err(RunError::TimedOut) => Err(invalid("Stopped after 10 minutes")),
        Err(RunError::Spawn(e)) => Err(invalid(&format!("Couldn't start the shell: {e}"))),
    }
}

/// The last line of `text` with something on it, without colour codes, cut when long.
fn last_line(text: &str) -> Option<String> {
    let text = plain(text);
    // A carriage return draws over its line, as progress bars do.
    let line = text
        .split(['\n', '\r'])
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    Some(match line.char_indices().nth(MAX_LINE_LEN) {
        Some((end, _)) => format!("{}…", &line[..end]),
        None => line.to_string(),
    })
}

/// A folder's id and an action's.
type Key = (String, String);

/// One stop flag per action running in a folder.
#[derive(Default)]
pub struct RunningActions {
    running: Mutex<HashMap<Key, Arc<AtomicBool>>>,
    ended: Condvar,
}

/// A registered run. It is over when this is dropped.
pub struct ActionRun {
    registry: Arc<RunningActions>,
    key: Key,
    pub cancel: Arc<AtomicBool>,
}

impl Drop for ActionRun {
    fn drop(&mut self) {
        self.registry.lock().remove(&self.key);
        self.registry.ended.notify_all();
    }
}

impl RunningActions {
    fn lock(&self) -> MutexGuard<'_, HashMap<Key, Arc<AtomicBool>>> {
        // A flag map has no invariant a panic could break.
        self.running.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Registers a run, unless the action already runs in that folder.
    pub fn begin(self: &Arc<Self>, root_id: &str, action_id: &str) -> AppResult<ActionRun> {
        let key = (root_id.to_string(), action_id.to_string());
        let mut running = self.lock();
        if running.contains_key(&key) {
            return Err(invalid("It is already running"));
        }
        let cancel = Arc::new(AtomicBool::new(false));
        running.insert(key.clone(), cancel.clone());
        Ok(ActionRun {
            registry: self.clone(),
            key,
            cancel,
        })
    }

    pub fn stop(&self, root_id: &str, action_id: &str) {
        self.flag(|(root, action)| root == root_id && action == action_id);
    }

    /// Stops the action in every folder.
    pub fn stop_action(&self, action_id: &str) {
        self.flag(|(_, action)| action == action_id);
    }

    /// Stops what runs in these folders and waits until it is over, for `limit` at most.
    pub fn stop_roots(&self, root_ids: &[String], limit: Duration) {
        self.stop_and_wait(limit, |(root, _)| root_ids.contains(root));
    }

    /// The same for everything, when the app quits, so no process is left behind.
    pub fn stop_all(&self, limit: Duration) {
        self.stop_and_wait(limit, |_| true);
    }

    fn flag(&self, wanted: impl Fn(&Key) -> bool) {
        for (key, flag) in self.lock().iter() {
            if wanted(key) {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }

    fn stop_and_wait(&self, limit: Duration, wanted: impl Fn(&Key) -> bool) {
        self.flag(&wanted);
        // Going on either way: there is nothing to do about a run that did not end.
        let _ = self
            .ended
            .wait_timeout_while(self.lock(), limit, |running| running.keys().any(&wanted));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(command: &str, cancel: &AtomicBool) -> AppResult<ActionEnd> {
        let cwd = std::env::temp_dir();
        let limit = Duration::from_secs(10);
        run(Path::new("/bin/sh"), command, &cwd, cancel, limit)
    }

    fn failed(command: &str) -> String {
        match sh(command, &AtomicBool::new(false)) {
            Err(e) => e.to_string(),
            Ok(end) => panic!("it ended as {end:?}"),
        }
    }

    #[test]
    fn titles_and_commands_are_checked() {
        assert_eq!(clean_title("  Build ").expect("a title"), "Build");
        assert!(clean_title("  ").is_err());
        assert!(clean_title("a\nb").is_err());
        assert!(clean_title(&"é".repeat(40)).is_ok());
        assert!(clean_title(&"é".repeat(41)).is_err());
        assert_eq!(clean_command(" a\nb ").expect("a command"), "a\nb");
        assert!(clean_command("\n").is_err());
        assert!(clean_command("a\0b").is_err());
        assert!(clean_command(&"a".repeat(4001)).is_err());
    }

    #[test]
    fn actions_are_saved_edited_and_deleted() {
        let dir = std::env::temp_dir().join(format!("tiny-coder-actions-{}", new_id()));
        let file = dir.join("custom-actions.json");
        let load = || CustomActionStore::load(file.clone()).expect("the store");
        let store = load();
        let build = store.save(None, "Build", "make").expect("saved");
        let test = store.save(None, "Test", "make test").expect("saved");
        assert!(store.save(None, "build", "x").is_err());
        assert!(matches!(
            store.save(Some("gone"), "Other", "x"),
            Err(AppError::NotFound(_))
        ));
        let edited = store
            .save(Some(&build.id), "BUILD", "make all")
            .expect("its own title");
        assert_eq!(load().list(), [edited, test.clone()]);
        store.delete(&build.id).expect("deleted");
        assert!(matches!(
            store.delete(&build.id),
            Err(AppError::NotFound(_))
        ));
        assert_eq!(load().list(), [test]);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_failure_says_the_last_line_or_the_code() {
        let ran = sh("true", &AtomicBool::new(false)).expect("it runs");
        assert_eq!(ran, ActionEnd::Finished);
        assert_eq!(
            failed("echo out; printf '\\033[31mbad\\033[0m\\n\\n' >&2; exit 2"),
            "bad"
        );
        assert_eq!(failed("echo out; exit 2"), "out");
        assert_eq!(failed("exit 3"), "Exited with code 3");
    }

    #[test]
    fn stopping_ends_the_run_and_frees_the_action() {
        let actions = Arc::new(RunningActions::default());
        let run = actions.begin("root", "a").expect("not running");
        assert!(actions.begin("root", "a").is_err());
        std::thread::scope(|scope| {
            let ended = scope.spawn(move || sh("sleep 20; sleep 20", &run.cancel));
            std::thread::sleep(Duration::from_millis(200));
            actions.stop_all(Duration::from_secs(10));
            assert!(actions.begin("root", "a").is_ok());
            let end = ended.join().expect("no panic").expect("no error");
            assert_eq!(end, ActionEnd::Stopped);
        });
    }
}
