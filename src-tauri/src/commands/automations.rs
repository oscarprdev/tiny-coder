use std::sync::Arc;

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use super::blocking;
use super::workspace::check_effort;
use crate::error::{AppError, AppResult};
use crate::models::{Automation, AutomationEvent, AutomationInput, RunStatus};
use crate::scheduler::{self, Scheduler};
use crate::services::automations::{is_running, AutomationStore};
use crate::services::provider::Providers;
use crate::services::schedule;
use crate::services::turns::TurnRegistry;
use crate::services::workspace::now_millis;
use crate::state::WorkspaceState;

#[tauri::command]
pub async fn list_automations(
    store: State<'_, Arc<AutomationStore>>,
) -> AppResult<Vec<Automation>> {
    Ok(store.list())
}

/// Creates an automation when there is no `id`, else changes that one.
#[tauri::command]
pub async fn save_automation(
    id: Option<String>,
    mut input: AutomationInput,
    store: State<'_, Arc<AutomationStore>>,
    workspace: State<'_, WorkspaceState>,
    providers: State<'_, Arc<Providers>>,
    scheduler: State<'_, Scheduler>,
) -> AppResult<Automation> {
    let old = id.as_deref().map(|id| store.get(id)).transpose()?;
    // Its own model stays accepted after it leaves the list.
    let saved = old.as_ref().map(|a| a.model.as_str());
    providers.check_model(&input.model, &[saved])?;
    check_effort(&input.effort)?;
    {
        let workspace = workspace.lock()?;
        let worktree_id = input.worktree_id.as_deref();
        scheduler::check_folder(&workspace, &input.project_id, worktree_id)?;
        if let Some(thread_id) = input.thread_id.as_deref() {
            let here =
                scheduler::in_folder(&workspace, thread_id, &input.project_id, worktree_id);
            if !here {
                // The one it had is left behind by a new folder, or was deleted.
                let had = old.and_then(|a| a.thread_id);
                if had.as_deref() != Some(thread_id) && workspace.thread(thread_id).is_ok() {
                    return Err(AppError::InvalidInput(
                        "That thread is in another folder".into(),
                    ));
                }
                input.thread_id = None;
            }
        }
    }
    let store = store.inner().clone();
    let automation = blocking(move || store.save(id.as_deref(), input, now_millis())).await?;
    scheduler.wake();
    Ok(automation)
}

/// Also stops its running turn.
#[tauri::command]
pub async fn delete_automation(
    id: String,
    store: State<'_, Arc<AutomationStore>>,
    turns: State<'_, TurnRegistry>,
    scheduler: State<'_, Scheduler>,
) -> AppResult<()> {
    let store = store.inner().clone();
    // Deleted first: a run that has no turn yet sees it is gone and doesn't start one.
    let gone = blocking(move || store.delete(&id)).await?;
    stop_runs(&turns, &[gone]);
    scheduler.wake();
    Ok(())
}

#[tauri::command]
pub async fn set_automation_paused(
    id: String,
    paused: bool,
    store: State<'_, Arc<AutomationStore>>,
    workspace: State<'_, WorkspaceState>,
    scheduler: State<'_, Scheduler>,
) -> AppResult<Automation> {
    if !paused {
        let automation = store.get(&id)?;
        scheduler::check_folder(
            &*workspace.lock()?,
            &automation.project_id,
            automation.worktree_id.as_deref(),
        )?;
    }
    let store = store.inner().clone();
    let automation = blocking(move || store.set_paused(&id, paused, now_millis())).await?;
    scheduler.wake();
    Ok(automation)
}

/// Runs it now, paused or not, and leaves its schedule alone. Returns once the run is started.
#[tauri::command]
pub async fn run_automation(
    id: String,
    app: AppHandle,
    store: State<'_, Arc<AutomationStore>>,
    workspace: State<'_, WorkspaceState>,
    providers: State<'_, Arc<Providers>>,
    turns: State<'_, TurnRegistry>,
    scheduler: State<'_, Scheduler>,
) -> AppResult<Automation> {
    let automation = store.get(&id)?;
    let model = automation.model.as_str();
    providers.check_model(model, &[Some(model)])?;
    check_effort(&automation.effort)?;
    scheduler::check_folder(
        &*workspace.lock()?,
        &automation.project_id,
        automation.worktree_id.as_deref(),
    )?;
    let thread_id = automation.thread_id.as_deref();
    if thread_id.is_some_and(|thread| automation.reuse_thread && turns.is_running(thread)) {
        return Err(AppError::InvalidInput("Its thread is busy".into()));
    }
    let store = store.inner().clone();
    let (started, run) = blocking(move || store.start_manual(&id, now_millis())).await?;
    scheduler.send_changed(&app.state::<Arc<AutomationStore>>(), &started.id);
    scheduler::launch(&app, started.clone(), run);
    Ok(started)
}

/// The next three times a schedule comes round.
#[tauri::command]
pub async fn preview_schedule(cron: String, timezone: String) -> AppResult<Vec<i64>> {
    schedule::upcoming(cron.trim(), &timezone, now_millis(), 3)
}

/// Says on `on_event` what Rust does with automations from now on, until the next watch.
#[tauri::command]
pub async fn automations_watch(
    on_event: Channel<AutomationEvent>,
    scheduler: State<'_, Scheduler>,
) -> AppResult<()> {
    scheduler.watch(on_event);
    Ok(())
}

/// Deletes the automations of a project that was removed. The removal is done, so a failure
/// here is only logged.
pub(crate) fn forget_project(app: &AppHandle, project_id: &str) {
    match app.state::<Arc<AutomationStore>>().forget_project(project_id) {
        Ok(gone) if !gone.is_empty() => {
            stop_runs(&app.state::<TurnRegistry>(), &gone);
            let ids = gone.into_iter().map(|a| a.id).collect();
            app.state::<Scheduler>()
                .send(AutomationEvent::Removed { ids });
        }
        Ok(_) => {}
        Err(e) => log::error!("could not delete the automations of a removed project: {e}"),
    }
}

/// The same for a removed worktree, whose automations are paused.
pub(crate) fn forget_worktree(app: &AppHandle, worktree_id: &str) {
    let store = app.state::<Arc<AutomationStore>>();
    match store.forget_worktree(worktree_id) {
        Ok(paused) => {
            stop_runs(&app.state::<TurnRegistry>(), &paused);
            for automation in paused {
                app.state::<Scheduler>()
                    .send_changed(&store, &automation.id);
            }
        }
        Err(e) => log::error!("could not pause the automations of a removed worktree: {e}"),
    }
}

/// Stops the turns of the runs these automations have going.
fn stop_runs(turns: &TurnRegistry, automations: &[Automation]) {
    let running = automations.iter().filter(|a| is_running(a));
    for run in running.flat_map(|a| &a.runs) {
        if let (RunStatus::Running, Some(thread_id)) = (run.status, run.thread_id.as_deref()) {
            turns.stop(thread_id);
        }
    }
}
