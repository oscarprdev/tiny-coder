//! Starts automations when they are due, while the app is open, and tells the webview what they
//! do. Each run is a turn like one the user sends.

use std::sync::atomic::Ordering;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::commands::workspace::{check_effort, start_turn, SendRequest};
use crate::error::{AppError, AppResult};
use crate::models::{
    Automation, AutomationEvent, AutomationNotify, AutomationRun, Message, MessageRole, RunStatus,
};
use crate::services::agent::Agent;
use crate::services::attachments::AttachmentStore;
use crate::services::automations::{AutomationStore, QUIT};
use crate::services::builtin_skills::BuiltinSkills;
use crate::services::mcp::Mcp;
use crate::services::provider::Providers;
use crate::services::schedule;
use crate::services::turns::TurnRegistry;
use crate::services::workspace::{now_millis, WorkspaceStore};
use crate::state::WorkspaceState;

/// The longest the scheduler sleeps: a sleeping Mac stops monotonic timers, so the wall clock
/// has to be looked at again.
const MAX_WAIT: Duration = Duration::from_secs(30);
/// The shortest, so a run that can't be recorded is not tried without pause.
const MIN_WAIT: Duration = Duration::from_secs(1);
const THREAD_BUSY: &str = "Its thread was busy";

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
        .spawn(move || loop {
            tick(&app);
            let store = app.state::<Arc<AutomationStore>>();
            let wait = store.next_due().map_or(MAX_WAIT, |due| {
                let left = due.saturating_sub(now_millis()).max(0) as u64;
                Duration::from_millis(left).clamp(MIN_WAIT, MAX_WAIT)
            });
            app.state::<Scheduler>().sleep(wait);
        });
    if let Err(e) = spawned {
        log::error!("automations won't run by themselves: {e}");
    }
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
            notify(app, &id, run.status, run.detail.as_deref());
            continue;
        }
        match store.get(&id) {
            Ok(automation) => launch(app, automation, run),
            // Deleted just now.
            Err(e) => log::info!("a due automation is gone: {e}"),
        }
    }
}

/// Runs a recorded run on a thread of its own.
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

/// Writes how a run ended and tells the webview.
fn end(app: &AppHandle, id: &str, run_id: &str, status: RunStatus, detail: Option<&str>) {
    let store = app.state::<Arc<AutomationStore>>();
    if let Err(e) = store.finish_run(id, run_id, status, detail, now_millis()) {
        log::error!("could not save the end of an automation run: {e}");
    }
    app.state::<Scheduler>().send_changed(&store, id);
    notify(app, id, status, detail);
}

/// Tells the user how a run ended, if they asked to know and are not looking at the app, which
/// shows it itself.
fn notify(app: &AppHandle, id: &str, status: RunStatus, detail: Option<&str>) {
    let Ok(automation) = app.state::<Arc<AutomationStore>>().get(id) else {
        return;
    };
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
    let notification = app.notification().builder();
    if let Err(e) = notification.title(automation.name).body(body).show() {
        log::warn!("could not show a notification: {e}");
    }
}

/// The folder an automation runs in, if its project or worktree is still there.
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

/// The thread a run goes on in, and whether it was made for it.
fn thread_of(
    workspace: &WorkspaceState,
    automation: &Automation,
    run: &AutomationRun,
) -> AppResult<(String, bool)> {
    let project_id = automation.project_id.as_str();
    let worktree_id = automation.worktree_id.as_deref();
    let mut store = workspace.lock()?;
    let saved = automation.thread_id.as_deref().filter(|id| {
        automation.reuse_thread && in_folder(&store, id, project_id, worktree_id)
    });
    if let Some(id) = saved {
        return Ok((id.to_string(), false));
    }
    let title = match schedule::stamp(
        &automation.timezone,
        run.scheduled_at.unwrap_or(run.started_at),
    ) {
        Some(stamp) if !automation.reuse_thread => format!("{} · {stamp}", automation.name),
        _ => automation.name.clone(),
    };
    let thread = store.create_thread(project_id, worktree_id)?;
    store.rename_thread(&thread.id, &title)?;
    Ok((thread.id, true))
}

/// One run, from its checks to its end. An `Err` is a run that could not happen.
fn perform(app: &AppHandle, automation: &Automation, run: &AutomationRun) -> AppResult<()> {
    let store = app.state::<Arc<AutomationStore>>();
    let scheduler = app.state::<Scheduler>();
    let workspace = app.state::<WorkspaceState>();
    let turns = app.state::<TurnRegistry>();
    let providers = app.state::<Arc<Providers>>();
    let model = automation.model.as_str();

    // Checked before a thread is made, so a failure leaves no empty one behind.
    providers.check_model(model, &[Some(model)])?;
    check_effort(&automation.effort)?;
    check_folder(
        &*workspace.lock()?,
        &automation.project_id,
        automation.worktree_id.as_deref(),
    )?;

    let (thread_id, created) = thread_of(&workspace, automation, run)?;
    if !store.set_thread(automation, &run.id, &thread_id)? {
        return Ok(());
    }
    let Some(turn) = turns.try_begin(&thread_id) else {
        // Quitting: the run is left as it is, and the next launch says it was cut.
        if !turns.is_closing() {
            end(app, &automation.id, &run.id, RunStatus::Skipped, Some(THREAD_BUSY));
        }
        return Ok(());
    };
    // Deleted before there was a turn to stop.
    if store.get(&automation.id).is_err() {
        return Ok(());
    }
    // The automation's model was accepted when it was saved, and stays usable for it if it
    // leaves the list: a thread keeps the model it has.
    workspace.lock()?.set_thread_model(&thread_id, model)?;
    let request = SendRequest {
        thread_id: thread_id.clone(),
        text: automation.prompt.clone(),
        model: automation.model.clone(),
        effort: automation.effort.clone(),
        permission: automation.permission,
        attachment_ids: Vec::new(),
        references: Vec::new(),
        comments: Vec::new(),
    };
    let started = start_turn(
        request,
        &workspace,
        &app.state::<Agent>(),
        &app.state::<Arc<AttachmentStore>>(),
        &providers,
        &app.state::<Arc<BuiltinSkills>>(),
        &app.state::<Arc<Mcp>>(),
        move |_| turn,
    );
    let (turn, started) = match started {
        Ok(started) => started,
        Err(e) => {
            if created {
                if let Err(e) = workspace.lock()?.delete_thread(&thread_id) {
                    log::warn!("could not delete the thread of a run that did not start: {e}");
                }
            }
            return Err(e);
        }
    };
    scheduler.send(AutomationEvent::TurnStarted {
        automation_id: automation.id.clone(),
        thread: started.thread.clone(),
        messages: started.saved.clone(),
    });

    let reply = started.run(&turn.cancel, &mut |event| {
        scheduler.send(AutomationEvent::Turn {
            thread_id: thread_id.clone(),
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
    scheduler.send(AutomationEvent::TurnEnded {
        automation_id: automation.id.clone(),
        thread,
        thread_id: thread_id.clone(),
        messages: messages.clone(),
        completed,
    });
    // Written while `turn` is still held, so quitting waits for it.
    end(app, &automation.id, &run.id, status, detail);
    Ok(())
}

/// How a turn that was saved ended, and what to keep of it: the answer, else why there is none.
fn outcome(messages: &[Message], completed: bool, stopped: bool) -> (RunStatus, Option<&str>) {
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
