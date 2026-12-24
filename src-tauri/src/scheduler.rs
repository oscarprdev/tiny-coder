//! Starts automations when they are due, while the app is open, and tells the webview what they
//! do. Each run is a turn like one the user sends.

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::commands::workspace::{check_effort, start_turn, SendRequest};
use crate::error::{AppError, AppResult};
use crate::models::{
    ActivityEvent, ActivityKind, Automation, AutomationBranch, AutomationEvent, AutomationNotify,
    AutomationRun, AutomationTarget, Message, MessageRole, RunStatus, Worktree,
};
use crate::project_watch;
use crate::services::agent::Agent;
use crate::services::attachments::AttachmentStore;
use crate::services::automations::{AutomationStore, QUIT, THREAD_BUSY};
use crate::services::bots::{BotStore, Bots};
use crate::services::builtin_skills::BuiltinSkills;
use crate::services::git;
use crate::services::mcp::Mcp;
use crate::services::provider::Providers;
use crate::services::schedule;
use crate::services::turns::{Turn, TurnRegistry};
use crate::services::workspace::{now_millis, WorkspaceStore};
use crate::state::{WorkspaceState, WorktreesDir};

/// The longest the scheduler sleeps: a sleeping Mac stops monotonic timers, so the wall clock
/// has to be looked at again.
const MAX_WAIT: Duration = Duration::from_secs(30);
/// The shortest, so a run that can't be recorded is not tried without pause.
const MIN_WAIT: Duration = Duration::from_secs(1);

#[derive(Default)]
pub struct Scheduler {
    /// Something changed since the scheduler last looked.
    changed: Mutex<bool>,
    wake: Condvar,
    /// The webview's ear; a reload replaces it.
    watcher: Mutex<Option<Channel<AutomationEvent>>>,
}

impl Scheduler {
    fn watcher(&self) -> MutexGuard<'_, Option<Channel<AutomationEvent>>> {
        // It is only ever replaced whole.
        self.watcher.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn watch(&self, watcher: Channel<AutomationEvent>) {
        *self.watcher() = Some(watcher);
    }

    pub fn send(&self, event: AutomationEvent) {
        if let Some(watcher) = self.watcher().as_ref() {
            // It only fails once the webview is gone.
            let _ = watcher.send(event);
        }
    }

    /// Tells the automation as it is now. It is read while the watcher is held, so an older
    /// state can't arrive after a newer one.
    pub fn send_changed(&self, store: &AutomationStore, id: &str) {
        let watcher = self.watcher();
        if let (Some(watcher), Ok(automation)) = (watcher.as_ref(), store.get(id)) {
            let _ = watcher.send(AutomationEvent::Changed {
                automation: Box::new(automation),
            });
        }
    }

    /// `send_changed` for a bot.
    pub fn send_bot(&self, store: &BotStore, id: &str) {
        let watcher = self.watcher();
        if let (Some(watcher), Ok(bot)) = (watcher.as_ref(), store.get(id)) {
            let _ = watcher.send(AutomationEvent::BotChanged { bot: Box::new(bot) });
        }
    }

    /// Tells what `write` returns, and holds the watcher while it writes, so no `send_changed`
    /// can tell what it wrote before these events do. `write` must not use the scheduler.
    fn send_after<T>(&self, write: impl FnOnce() -> (T, Vec<AutomationEvent>)) -> T {
        let watcher = self.watcher();
        let (out, events) = write();
        if let Some(watcher) = watcher.as_ref() {
            for event in events {
                // It only fails once the webview is gone.
                let _ = watcher.send(event);
            }
        }
        out
    }

    /// Makes the scheduler look at the schedules again.
    pub fn wake(&self) {
        *self.changed.lock().unwrap_or_else(|e| e.into_inner()) = true;
        self.wake.notify_one();
    }

    fn sleep(&self, limit: Duration) {
        let changed = self.changed.lock().unwrap_or_else(|e| e.into_inner());
        let mut changed = self
            .wake
            .wait_timeout_while(changed, limit, |changed| !*changed)
            .unwrap_or_else(|e| e.into_inner())
            .0;
        *changed = false;
    }
}

/// Starts the scheduler's thread. Call it once everything it reads is managed.
pub fn start(app: AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("automations".into())
        .spawn(move || {
            tell_cut(&app);
            loop {
                tick(&app);
                let store = app.state::<Arc<AutomationStore>>();
                let wait = store.next_due().map_or(MAX_WAIT, |due| {
                    let left = due.saturating_sub(now_millis()).max(0) as u64;
                    Duration::from_millis(left).clamp(MIN_WAIT, MAX_WAIT)
                });
                app.state::<Scheduler>().sleep(wait);
            }
        });
    if let Err(e) = spawned {
        log::error!("automations won't run by themselves: {e}");
    }
}

/// Logs the runs a quit or a crash cut, which ended with nobody to tell. No notification.
fn tell_cut(app: &AppHandle) {
    let store = app.state::<Arc<AutomationStore>>();
    let events = store.take_cut().into_iter().filter_map(|(id, run_id)| {
        let automation = store.placed(&id).ok()?;
        let run = automation.runs.iter().find(|r| r.id == run_id)?;
        let thread_id = run.thread_id.as_deref();
        let kind = ActivityKind::AutomationStopped;
        let mut event = run_event(&automation, run, thread_id, kind);
        event.detail = Some(QUIT.into());
        Some(event)
    });
    project_watch::publish(app, events.collect());
}

/// Records what is due and starts its runs.
fn tick(app: &AppHandle) {
    // A run recorded while quitting could never start.
    if app.state::<TurnRegistry>().is_closing() {
        return;
    }
    let store = app.state::<Arc<AutomationStore>>();
    let due = match store.take_due(now_millis()) {
        Ok(due) => due,
        Err(e) => return log::error!("could not record the due automations: {e}"),
    };
    for (id, run) in due {
        app.state::<Scheduler>().send_changed(&store, &id);
        if run.status != RunStatus::Running {
            ended(app, &id, &run.id, run.status, run.detail.as_deref());
            continue;
        }
        match store.placed(&id) {
            Ok(automation) => launch(app, automation, run),
            // Deleted just now.
            Err(e) => log::info!("a due automation is gone: {e}"),
        }
    }
}

/// Runs a recorded run on a thread of its own. The automation is as `AutomationStore::placed`.
pub fn launch(app: &AppHandle, automation: Automation, run: AutomationRun) {
    let (handle, id, run_id) = (app.clone(), automation.id.clone(), run.id.clone());
    let spawned = std::thread::Builder::new()
        .name("automation-run".into())
        .spawn(move || {
            if let Err(e) = perform(&handle, &automation, &run) {
                log::error!("an automation run failed: {e}");
                let why = e.public_message();
                end(&handle, &automation.id, &run.id, RunStatus::Failed, Some(&why));
            }
        });
    if let Err(e) = spawned {
        log::error!("could not start an automation run: {e}");
        end(app, &id, &run_id, RunStatus::Failed, Some("Something went wrong"));
    }
}

/// The run of a workflow's next step, recorded and not started yet, with its automation.
type Step = (Automation, AutomationRun);

/// Writes how a run ended. When it `follows`, having completed, the next step of its workflow
/// is recorded with it and returned.
fn write_end(
    store: &AutomationStore,
    id: &str,
    run_id: &str,
    status: RunStatus,
    detail: Option<&str>,
    follows: bool,
) -> Option<Step> {
    let now = now_millis();
    let written = match follows {
        true => store.complete_run(id, run_id, detail, now),
        false => store
            .finish_run(id, run_id, status, detail, now)
            .map(|()| None),
    };
    written.unwrap_or_else(|e| {
        log::error!("could not save the end of an automation run: {e}");
        None
    })
}

/// Writes how a run that nothing follows ended and tells the webview.
fn end(app: &AppHandle, id: &str, run_id: &str, status: RunStatus, detail: Option<&str>) {
    let store = app.state::<Arc<AutomationStore>>();
    write_end(&store, id, run_id, status, detail, false);
    app.state::<Scheduler>().send_changed(&store, id);
    ended(app, id, run_id, status, detail);
}

/// What the activity log says of a run.
fn run_event(
    automation: &Automation,
    run: &AutomationRun,
    thread_id: Option<&str>,
    kind: ActivityKind,
) -> ActivityEvent {
    let (project_id, worktree_id) = automation.folder_of(run);
    let mut event = ActivityEvent::new(project_id, kind, &automation.name);
    event.folder_id = Some(worktree_id.unwrap_or(project_id).to_string());
    event.thread_id = thread_id.map(str::to_string);
    event.automation_id = Some(automation.id.clone());
    event
}

/// Every end of a run comes through here, once: it is logged, then the user is told.
pub(crate) fn ended(
    app: &AppHandle,
    id: &str,
    run_id: &str,
    status: RunStatus,
    detail: Option<&str>,
) {
    let Ok(automation) = app.state::<Arc<AutomationStore>>().placed(id) else {
        return;
    };
    if let Some(run) = automation.runs.iter().find(|r| r.id == run_id) {
        let kind = match status {
            // Not an end.
            RunStatus::Running => return,
            RunStatus::Completed => ActivityKind::AutomationCompleted,
            RunStatus::Failed => ActivityKind::AutomationFailed,
            RunStatus::Stopped => ActivityKind::AutomationStopped,
            RunStatus::Missed => ActivityKind::AutomationMissed,
            RunStatus::Skipped => ActivityKind::AutomationSkipped,
        };
        let thread_id = run.thread_id.as_deref();
        let mut event = run_event(&automation, run, thread_id, kind);
        // Of a completed one it is the answer.
        if status != RunStatus::Completed {
            event.detail = detail.and_then(project_watch::first_line);
        }
        project_watch::publish(app, vec![event]);
        if let Some(thread_id) = thread_id {
            project_watch::nudge_thread(app, thread_id);
        }
    }
    notify(app, automation, run_id, status, detail);
}

/// Tells the user how a run ended, if they asked to know and are not looking at the app, which
/// shows it itself.
fn notify(
    app: &AppHandle,
    automation: Automation,
    run_id: &str,
    status: RunStatus,
    detail: Option<&str>,
) {
    let headline = match (status, automation.notify) {
        (RunStatus::Completed, AutomationNotify::All) => "Completed",
        (RunStatus::Failed, AutomationNotify::All | AutomationNotify::Failures) => "Failed",
        (RunStatus::Missed, AutomationNotify::All | AutomationNotify::Failures) => "Missed",
        _ => return,
    };
    let window = app.get_webview_window("main");
    if window.is_some_and(|window| window.is_focused().unwrap_or(false)) {
        return;
    }
    let body = match detail.and_then(|detail| detail.trim().lines().next()) {
        Some(line) => format!("{headline}: {line}"),
        None => headline.to_string(),
    };
    let title = match project_of(app, &automation, run_id) {
        Some(project) => format!("{} · {project}", automation.name),
        None => automation.name,
    };
    let notification = app.notification().builder();
    if let Err(e) = notification.title(title).body(body).show() {
        log::warn!("could not show a notification: {e}");
    }
}

/// The name of a run's project, to tell it from the others of an automation that has several.
fn project_of(app: &AppHandle, automation: &Automation, run_id: &str) -> Option<String> {
    if automation.more_targets.is_empty() {
        return None;
    }
    let run = automation.runs.iter().find(|r| r.id == run_id)?;
    let workspace = app.state::<WorkspaceState>();
    let store = workspace.lock().ok()?;
    let project = store.project(automation.folder_of(run).0).ok()?;
    Some(project.name.clone())
}

/// Whether a folder of an automation is there: its project, or its worktree.
pub fn check_folder(
    workspace: &WorkspaceStore,
    project_id: &str,
    worktree_id: Option<&str>,
) -> AppResult<()> {
    workspace.project(project_id)?;
    if let Some(id) = worktree_id {
        if workspace.worktree(id)?.project_id != project_id {
            return Err(AppError::InvalidInput(
                "That worktree belongs to another project".into(),
            ));
        }
    }
    workspace.project_root(worktree_id.unwrap_or(project_id))?;
    Ok(())
}

/// Whether the thread exists in that folder.
pub fn in_folder(
    workspace: &WorkspaceStore,
    thread_id: &str,
    project_id: &str,
    worktree_id: Option<&str>,
) -> bool {
    workspace.thread(thread_id).is_ok_and(|thread| {
        thread.project_id == project_id && thread.worktree_id.as_deref() == worktree_id
    })
}

/// What was made for one run, to take back if it doesn't start.
struct Made {
    thread_id: String,
    /// Its repository and the worktree, for a run on a new branch.
    worktree: Option<(PathBuf, Worktree)>,
}

/// A worktree on a new branch for a run in this project.
fn run_worktree(
    app: &AppHandle,
    workspace: &WorkspaceState,
    project_id: &str,
) -> AppResult<(PathBuf, Worktree)> {
    let root = workspace.project_root(project_id)?;
    let dir = app.state::<WorktreesDir>().0.join(project_id);
    let (branch, path) = git::add_run_worktree(&root, &dir)?;
    let added = workspace.lock()?.add_worktree(project_id, &branch, &path);
    match added {
        Ok(worktree) => {
            // Seen before an agent works there.
            project_watch::nudge(app, &worktree.id);
            Ok((root, worktree))
        }
        Err(e) => {
            remove_run_branch(&root, &path, &branch);
            Err(e)
        }
    }
}

/// Removes a run's worktree and branch, which nothing ran on. A failure is only logged.
fn remove_run_branch(root: &Path, path: &Path, branch: &str) {
    let removed = git::remove_worktree(root, path, false)
        .and_then(|()| git::delete_branch(root, branch, false));
    if let Err(e) = removed {
        log::warn!("could not remove the worktree of a run that did not start: {e}");
    }
}

/// The thread a run goes on in, and what was made for it.
fn thread_of(
    app: &AppHandle,
    workspace: &WorkspaceState,
    automation: &Automation,
    target: &AutomationTarget,
    run: &AutomationRun,
) -> AppResult<(String, Option<Made>)> {
    let project_id = target.project_id.as_str();
    // Made before the store is locked: it fetches.
    let new = match automation.branch {
        AutomationBranch::New => Some(run_worktree(app, workspace, project_id)?),
        AutomationBranch::Current => None,
    };
    let worktree_id = new
        .as_ref()
        .map(|(_, worktree)| worktree.id.as_str())
        .or(target.worktree_id.as_deref());
    let mut store = workspace.lock()?;
    let saved = target.thread_id.as_deref().filter(|id| {
        automation.reuse_thread && in_folder(&store, id, project_id, worktree_id)
    });
    if let Some(id) = saved {
        return Ok((id.to_string(), None));
    }
    let title = match schedule::stamp(
        &automation.timezone,
        run.scheduled_at.unwrap_or(run.started_at),
    ) {
        Some(stamp) if !automation.reuse_thread => format!("{} · {stamp}", automation.name),
        _ => automation.name.clone(),
    };
    let thread = store.create_automation_thread(project_id, worktree_id, &automation.id, &title);
    drop(store);
    match thread {
        Ok(thread) => {
            let made = Made {
                thread_id: thread.id.clone(),
                worktree: new,
            };
            Ok((thread.id, Some(made)))
        }
        Err(e) => {
            if let Some((root, worktree)) = new {
                discard_worktree(workspace, &root, &worktree);
            }
            Err(e)
        }
    }
}

fn discard_worktree(workspace: &WorkspaceState, root: &Path, worktree: &Worktree) {
    remove_run_branch(root, Path::new(&worktree.path), &worktree.name);
    let forgotten = workspace
        .lock()
        .and_then(|mut workspace| workspace.forget_worktree(&worktree.id));
    if let Err(e) = forgotten {
        log::warn!("could not forget the worktree of a run that did not start: {e}");
    }
}

/// Takes back what was made for a run that did not start.
fn discard(workspace: &WorkspaceState, made: Option<Made>) -> AppResult<()> {
    let Some(made) = made else { return Ok(()) };
    match workspace.lock()?.delete_thread(&made.thread_id) {
        // Deleting the automation got to it first.
        Ok(()) | Err(AppError::NotFound(_)) => {}
        Err(e) => return Err(e),
    }
    if let Some((root, worktree)) = made.worktree {
        discard_worktree(workspace, &root, &worktree);
    }
    Ok(())
}

/// One run, from its checks to its end, and then the steps linked after it, in its thread and
/// under its turn. An `Err` is a run that could not happen; a step ends its own.
fn perform(app: &AppHandle, automation: &Automation, run: &AutomationRun) -> AppResult<()> {
    let store = app.state::<Arc<AutomationStore>>();
    let scheduler = app.state::<Scheduler>();
    let workspace = app.state::<WorkspaceState>();
    let turns = app.state::<TurnRegistry>().inner();
    let providers = app.state::<Arc<Providers>>();
    let model = automation.model.as_str();

    // Checked before a thread is made, so a failure leaves no empty one behind.
    providers.check_model(model, &[Some(model)])?;
    check_effort(&automation.effort)?;
    let target = automation.target_of(run);
    let worktree_id = target.worktree_id.as_deref();
    check_folder(&*workspace.lock()?, &target.project_id, worktree_id)?;
    let (thread_id, made) = thread_of(app, &workspace, automation, &target, run)?;
    // Taken before the run has its thread: another run of the automation can tell the webview
    // of it from then on, and its Stop needs a turn to set.
    let turn = turns.try_begin(&thread_id);
    if !store.set_thread(&automation.id, &run.id, &thread_id)? {
        discard(&workspace, made)?;
        return Ok(());
    }
    let Some(turn) = turn else {
        // Quitting: the run is left as it is, and the next launch says it was cut.
        if !turns.is_closing() {
            end(app, &automation.id, &run.id, RunStatus::Skipped, Some(THREAD_BUSY));
        }
        return Ok(());
    };
    // Deleted before there was a turn to stop.
    if store.get(&automation.id).is_err() {
        discard(&workspace, made)?;
        return Ok(());
    }
    scheduler.send_changed(&store, &automation.id);
    let mut next = run_turn(app, automation, run, &thread_id, turn, made)?;
    while let Some((step, turn)) = next {
        next = run_step(app, step, &thread_id, turn);
    }
    Ok(())
}

/// Runs a step in the head's thread, under the turn held since the head's, so Stop reaches it and
/// nothing else gets in between. One that can't start ends there, and its workflow with it.
fn run_step<'t>(
    app: &'t AppHandle,
    (automation, run): Step,
    thread_id: &str,
    turn: Turn<'t>,
) -> Option<(Step, Turn<'t>)> {
    // The webview still holds the thread as working, so it is told first.
    let drop_step = |status: RunStatus, detail: Option<&str>| {
        app.state::<Scheduler>().send(AutomationEvent::TurnEnded {
            automation_id: Some(automation.id.clone()),
            thread: None,
            thread_id: thread_id.to_string(),
            messages: Vec::new(),
            completed: false,
            continues: false,
        });
        end(app, &automation.id, &run.id, status, detail);
    };
    if turn.cancel.load(Ordering::SeqCst) {
        let closing = app.state::<TurnRegistry>().is_closing();
        drop_step(RunStatus::Stopped, closing.then_some(QUIT));
        return None;
    }
    let model = automation.model.as_str();
    let ready = app
        .state::<Arc<AutomationStore>>()
        .get(&automation.id)
        .and_then(|_| {
            let providers = app.state::<Arc<Providers>>();
            providers.check_model(model, &[Some(model)])
        })
        .and_then(|_| check_effort(&automation.effort));
    match ready.and_then(|()| run_turn(app, &automation, &run, thread_id, turn, None)) {
        Ok(next) => next,
        Err(e) => {
            log::error!("a step of a workflow did not start: {e}");
            drop_step(RunStatus::Failed, Some(&e.public_message()));
            None
        }
    }
}

/// The turn of a run, until its end is written. Returns the step that follows it, with the turn
/// to run it under. An `Err` is a turn that did not start.
fn run_turn<'t>(
    app: &AppHandle,
    automation: &Automation,
    run: &AutomationRun,
    thread_id: &str,
    turn: Turn<'t>,
    made: Option<Made>,
) -> AppResult<Option<(Step, Turn<'t>)>> {
    let store = app.state::<Arc<AutomationStore>>();
    let scheduler = app.state::<Scheduler>();
    let workspace = app.state::<WorkspaceState>();
    let turns = app.state::<TurnRegistry>();
    let providers = app.state::<Arc<Providers>>();
    let model = automation.model.as_str();
    // The automation's model was accepted when it was saved, and stays usable for it if it
    // leaves the list: a thread keeps the model it has.
    workspace.lock()?.set_thread_model(thread_id, model)?;
    let request = SendRequest {
        thread_id: thread_id.to_string(),
        text: automation.prompt.clone(),
        model: automation.model.clone(),
        effort: automation.effort.clone(),
        permission: automation.permission,
        attachment_ids: Vec::new(),
        references: Vec::new(),
        comments: Vec::new(),
        written_by: None,
        onward: false,
    };
    let started = start_turn(
        request,
        &workspace,
        &app.state::<Agent>(),
        &app.state::<Arc<AttachmentStore>>(),
        &providers,
        &app.state::<Arc<BuiltinSkills>>(),
        &app.state::<Arc<Mcp>>(),
        &app.state::<Arc<Bots>>(),
        move |_| turn,
    );
    let (turn, started) = match started {
        Ok(started) => started,
        Err(e) => {
            if let Err(e) = discard(&workspace, made) {
                log::warn!("could not take back a run that did not start: {e}");
            }
            return Err(e);
        }
    };
    scheduler.send(AutomationEvent::TurnStarted {
        automation_id: Some(automation.id.clone()),
        worktree: made.and_then(|made| made.worktree).map(|(_, worktree)| worktree),
        thread: started.thread.clone(),
        messages: started.saved.clone(),
    });
    let kind = ActivityKind::AutomationStarted;
    let event = run_event(automation, run, Some(thread_id), kind);
    project_watch::publish(app, vec![event]);

    let reply = started.run(&turn.cancel, &turn.pause, &mut |event| {
        scheduler.send(AutomationEvent::Turn {
            thread_id: thread_id.to_string(),
            event,
        });
    });
    // Read now: once the webview hears of the end it may send the next message.
    let stopped = turn.cancel.load(Ordering::SeqCst);
    let result = reply.and_then(|reply| started.finish(&workspace, reply));
    let (thread, messages, completed, failure) = match result {
        Ok(result) => (Some(result.thread), result.messages, result.completed, None),
        Err(e) => {
            log::error!("an automation run failed: {e}");
            (None, Vec::new(), false, Some(e.public_message()))
        }
    };
    let (status, detail) = outcome(&messages, completed, stopped);
    let detail = match (&failure, status) {
        (Some(why), _) => Some(why.as_str()),
        (None, RunStatus::Stopped) if turns.is_closing() => Some(QUIT),
        _ => detail,
    };
    let follows = status == RunStatus::Completed && !stopped;
    // Written while `turn` is still held, so quitting waits for it.
    let next = scheduler.send_after(|| {
        let next = write_end(&store, &automation.id, &run.id, status, detail, follows);
        let mut events = vec![AutomationEvent::TurnEnded {
            automation_id: Some(automation.id.clone()),
            thread,
            thread_id: thread_id.to_string(),
            messages: messages.clone(),
            completed,
            continues: next.is_some(),
        }];
        // Before the change of the one that ended: the webview lets go of a thread whose run is
        // over when it knows of no other going in it.
        if let Some((step, _)) = &next {
            events.push(AutomationEvent::Changed {
                automation: Box::new(step.clone()),
            });
        }
        (next, events)
    });
    scheduler.send_changed(&store, &automation.id);
    ended(app, &automation.id, &run.id, status, detail);
    Ok(next.map(|step| (step, turn)))
}

/// How a turn that was saved ended, and what to keep of it: the answer, else why there is none.
pub(crate) fn outcome(messages: &[Message], completed: bool, stopped: bool) -> (RunStatus, Option<&str>) {
    let last = |roles: &[MessageRole]| {
        let found = messages.iter().rev().find(|m| roles.contains(&m.role));
        found.map(|m| m.text.as_str())
    };
    if completed {
        (RunStatus::Completed, last(&[MessageRole::Assistant]))
    } else if stopped {
        (RunStatus::Stopped, None)
    } else {
        let why = last(&[MessageRole::Activity, MessageRole::Assistant]);
        (RunStatus::Failed, why)
    }
}
