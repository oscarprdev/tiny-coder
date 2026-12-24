//! Looks at the folders of the projects that have a bot, and takes what happens in them to the
//! activity log and the webview.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::models::{
    ActivityEvent, ActivityKind, ChecksState, Forge, MergeState, Message, PullRequest, RunStatus,
    ThreadSummary,
};
use crate::scheduler;
use crate::services::activity::Look;
use crate::services::bots::Bots;
use crate::services::gitlab::Gitlab;
use crate::services::pulls::Pulls;
use crate::services::turns::TurnRegistry;
use crate::services::{git, github_api, remote};
use crate::state::WorkspaceState;

/// How often git is read in every folder, and pull requests where one is waiting.
const EVERY: Duration = Duration::from_secs(180);
/// How often pull requests are read elsewhere: the forge's limit is shared with the app's UI.
const PULLS_EVERY: Duration = Duration::from_secs(900);
/// How long none are read once the forge says its limit is reached.
const LIMITED: Duration = Duration::from_secs(900);
/// How long a nudge waits for others.
const GATHER: Duration = Duration::from_secs(2);
const MAX_DETAIL: usize = 200;

#[derive(Default)]
pub struct ProjectWatch {
    /// The folders to look at soon.
    nudged: Mutex<HashSet<String>>,
    wake: Condvar,
    /// The webview's ear; a reload replaces it.
    watcher: Mutex<Option<Channel<ActivityEvent>>>,
}

impl ProjectWatch {
    fn watcher(&self) -> MutexGuard<'_, Option<Channel<ActivityEvent>>> {
        // It is only ever replaced whole.
        self.watcher.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn watch(&self, watcher: Channel<ActivityEvent>) {
        *self.watcher() = Some(watcher);
    }

    fn nudged(&self) -> MutexGuard<'_, HashSet<String>> {
        // A set of ids has no invariant a panic could break.
        self.nudged.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn add(&self, folders: impl IntoIterator<Item = String>) {
        self.nudged().extend(folders);
        self.wake.notify_one();
    }
}

/// When pull requests were read, to spare the forge.
#[derive(Default)]
struct PullReads {
    /// Each folder's last read, and whether an open pull request was waiting then.
    folders: HashMap<String, (Instant, bool)>,
    limited_until: Option<Instant>,
}

impl PullReads {
    fn due(&self, folder_id: &str, asked: bool, now: Instant) -> bool {
        if self.limited_until.is_some_and(|until| now < until) {
            return false;
        }
        let last = self.folders.get(folder_id);
        asked
            || last.is_none_or(|(at, waiting)| {
                *waiting || now.saturating_duration_since(*at) >= PULLS_EVERY
            })
    }

    fn read(&mut self, folder_id: &str, now: Instant, waiting: bool) {
        self.folders.insert(folder_id.to_string(), (now, waiting));
    }
}

/// Whether the forge is still working on an open one.
fn waiting(pulls: &[PullRequest]) -> bool {
    pulls.iter().any(|p| {
        let merge = p.merge.as_ref();
        p.state == "open"
            && (p.checks == Some(ChecksState::Running)
                || merge.is_some_and(|m| m.state == MergeState::Checking))
    })
}

/// The only way into the log. What is of a project without a bot is left out.
pub fn publish(app: &AppHandle, mut new: Vec<ActivityEvent>) {
    let bots = app.state::<Arc<Bots>>();
    let list = bots.store.list();
    new.retain(|e| list.iter().any(|b| b.project(&e.project_id).is_some()));
    if new.is_empty() {
        return;
    }
    let watch = app.state::<ProjectWatch>();
    // Held while recording, so the webview hears of them in order.
    let watcher = watch.watcher();
    match bots.activity.record(new) {
        Ok(written) => {
            for event in written {
                if let Some(watcher) = watcher.as_ref() {
                    // It only fails once the webview is gone.
                    let _ = watcher.send(event);
                }
            }
        }
        Err(e) => log::error!("could not record what happened: {e}"),
    }
}

/// The first line of why something failed.
pub fn first_line(why: &str) -> Option<String> {
    let line = why.trim().lines().next()?;
    Some(line.chars().take(MAX_DETAIL).collect())
}

/// Look at that folder soon.
pub fn nudge(app: &AppHandle, folder_id: &str) {
    app.state::<ProjectWatch>().add([folder_id.to_string()]);
}

/// The project and its worktrees.
pub fn nudge_project(app: &AppHandle, project_id: &str) {
    match folders(app, |id| id == project_id) {
        Ok(found) => app
            .state::<ProjectWatch>()
            .add(found.into_iter().map(|(id, _)| id)),
        Err(e) => log::warn!("could not list the folders of a project: {e}"),
    }
}

/// The folder a thread works in.
pub fn nudge_thread(app: &AppHandle, thread_id: &str) {
    let workspace = app.state::<WorkspaceState>();
    let folder = workspace.lock().ok().and_then(|store| {
        let thread = store.thread(thread_id).ok()?;
        Some(
            thread
                .worktree_id
                .clone()
                .unwrap_or(thread.project_id.clone()),
        )
    });
    // The orchestrator's chat is in none.
    if let Some(folder) = folder.filter(|f| !f.is_empty()) {
        nudge(app, &folder);
    }
}

/// A turn the user or a bot started is over: tells it, unless it was in a bot's chat, and looks
/// at its folder. `end` is what was saved and whether the agent ended it.
pub fn turn_ended(
    app: &AppHandle,
    thread: &ThreadSummary,
    end: Result<(&[Message], bool), &AppError>,
    stopped: bool,
) {
    nudge_thread(app, &thread.id);
    let bot_chat = app
        .state::<Arc<Bots>>()
        .store
        .of_thread(&thread.id)
        .is_some();
    // Deleted or cleared away mid-turn, it has nothing to tell.
    let gone = app
        .state::<WorkspaceState>()
        .lock()
        .is_ok_and(|store| store.thread(&thread.id).is_err());
    if bot_chat || gone {
        return;
    }
    let (status, why) = match end {
        Ok((messages, completed)) => {
            let (status, why) = scheduler::outcome(messages, completed, stopped);
            (status, why.map(str::to_string))
        }
        Err(e) => (RunStatus::Failed, Some(e.public_message())),
    };
    let kind = match status {
        RunStatus::Completed => ActivityKind::TurnCompleted,
        RunStatus::Stopped => ActivityKind::TurnStopped,
        _ => ActivityKind::TurnFailed,
    };
    let mut event = ActivityEvent::new(&thread.project_id, kind, &thread.title);
    event.folder_id = Some(
        thread
            .worktree_id
            .clone()
            .unwrap_or_else(|| thread.project_id.clone()),
    );
    event.thread_id = Some(thread.id.clone());
    // Never the answer's text.
    if kind == ActivityKind::TurnFailed {
        event.detail = why.as_deref().and_then(first_line);
    }
    publish(app, vec![event]);
}

/// Starts the watch's thread. Call it once everything it reads is managed.
pub fn start(app: AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("project-watch".into())
        .spawn(move || {
            let mut due = Instant::now() + EVERY;
            let mut reads = PullReads::default();
            loop {
                let watch = app.state::<ProjectWatch>();
                let left = due.saturating_duration_since(Instant::now());
                let waited = watch
                    .wake
                    .wait_timeout_while(watch.nudged(), left, |nudged| nudged.is_empty())
                    .unwrap_or_else(|e| e.into_inner());
                let idle = waited.0.is_empty();
                drop(waited);
                if !idle {
                    std::thread::sleep(GATHER);
                }
                if app.state::<TurnRegistry>().is_closing() {
                    break;
                }
                let nudged = std::mem::take(&mut *watch.nudged());
                let now = Instant::now();
                let timer = now >= due;
                if timer {
                    due = now + EVERY;
                }
                if let Err(e) = look_at(&app, &nudged, timer, now, &mut reads) {
                    log::warn!("could not look at the projects: {e}");
                }
            }
        });
    if let Err(e) = spawned {
        log::error!("pull requests and conflicts won't be watched: {e}");
    }
}

/// The ids of the wanted projects and their worktrees, each with its project's.
fn folders(app: &AppHandle, wanted: impl Fn(&str) -> bool) -> AppResult<Vec<(String, String)>> {
    let workspace = app.state::<WorkspaceState>();
    let all = workspace.lock()?.snapshot();
    let projects = all.projects.into_iter().map(|p| (p.id.clone(), p.id));
    let worktrees = all.worktrees.into_iter().map(|w| (w.id, w.project_id));
    Ok(projects
        .chain(worktrees)
        .filter(|(_, project)| wanted(project))
        .collect())
}

/// Looks at the nudged folders of the projects with a bot, or at all of them on the `timer`.
fn look_at(
    app: &AppHandle,
    nudged: &HashSet<String>,
    timer: bool,
    now: Instant,
    reads: &mut PullReads,
) -> AppResult<()> {
    let bots = app.state::<Arc<Bots>>();
    let list = bots.store.list();
    let projects: HashSet<String> = list
        .iter()
        .flat_map(|b| b.projects.iter().map(|p| p.project_id.clone()))
        .collect();
    let folders = folders(app, |id| projects.contains(id))?;
    if timer {
        let ids = folders.iter().map(|(id, _)| id.clone()).collect();
        bots.activity.keep(&ids, &projects)?;
    }
    for (folder_id, project_id) in folders {
        if app.state::<TurnRegistry>().is_closing() {
            break;
        }
        let asked = nudged.contains(&folder_id);
        if !timer && !asked {
            continue;
        }
        let root = app.state::<WorkspaceState>().project_root(&folder_id);
        let seen = root
            .and_then(|root| look(app, &root, project_id, folder_id, asked, now, reads))
            .and_then(|look| bots.activity.observe(look));
        match seen {
            Ok(new) => publish(app, new),
            // Not a repository, or gone: what was known stays.
            Err(e) => log::debug!("could not look at a folder: {e}"),
        }
    }
    Ok(())
}

/// What a folder shows now. No lock is held while git or the forge answer.
fn look(
    app: &AppHandle,
    root: &Path,
    project_id: String,
    folder_id: String,
    asked: bool,
    now: Instant,
    reads: &mut PullReads,
) -> AppResult<Look> {
    let git = git::glance(root)?;
    let pulls = git.branch.as_deref().filter(|_| !git.on_default);
    let pulls = pulls.and_then(|branch| {
        let host = app.state::<Arc<Gitlab>>().host();
        let signed_in = match remote::forge(root, host.as_deref())? {
            Forge::Github => asked || github_api::signed_in(),
            Forge::Gitlab => asked || host.is_some(),
        };
        // Signed out, requests are scarce: only when something just happened there.
        if !signed_in || !reads.due(&folder_id, asked, now) {
            return None;
        }
        match app.state::<Pulls>().0.for_branch(root, branch) {
            Ok(pulls) => {
                reads.read(&folder_id, now, waiting(&pulls));
                Some(pulls)
            }
            // `due` refuses until then, so this is logged once.
            Err(e @ AppError::RateLimited(_)) => {
                log::warn!("pull requests won't be read for a while: {e}");
                reads.limited_until = Some(now + LIMITED);
                None
            }
            Err(e) => {
                log::debug!("could not read the pull requests of a folder: {e}");
                let was = reads.folders.get(&folder_id).is_some_and(|r| r.1);
                reads.read(&folder_id, now, was);
                None
            }
        }
    });
    Ok(Look {
        project_id,
        folder_id,
        branch: git.branch,
        head: git.head,
        halfway: git.halfway,
        conflicts: git.conflicts,
        pulls,
    })
}
