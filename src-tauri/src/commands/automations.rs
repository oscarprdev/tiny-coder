use std::sync::Arc;

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use super::blocking;
use super::workspace::check_effort;
use crate::error::{AppError, AppResult};
use crate::models::{Automation, AutomationEvent, AutomationInput, AutomationTarget, RunStatus};
use crate::scheduler::{self, Scheduler};
use crate::services::automations::{is_running, AutomationStore, Forgotten};
use crate::services::provider::Providers;
use crate::services::turns::TurnRegistry;
use crate::services::workspace::{now_millis, WorkspaceStore};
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
    // A linked one keeps its own place whatever the form says, and doesn't run there.
    if !id.as_deref().is_some_and(|id| store.is_linked(id)) {
        let workspace = workspace.lock()?;
        let had = old.map_or_else(Vec::new, |a| a.targets());
        let mut targets = input.targets();
        for target in &mut targets {
            let worktree_id = target.worktree_id.as_deref();
            scheduler::check_folder(&workspace, &target.project_id, worktree_id)?;
            let Some(thread_id) = target.thread_id.as_deref() else {
                continue;
            };
            if scheduler::in_folder(&workspace, thread_id, &target.project_id, worktree_id) {
                continue;
            }
            // The one it had is left behind by a new folder, or was deleted.
            let was_its = had
                .iter()
                .any(|t| t.thread_id.as_deref() == Some(thread_id));
            if !was_its && workspace.thread(thread_id).is_ok() {
                return Err(AppError::InvalidInput(
                    "That thread is in another folder".into(),
                ));
            }
            target.thread_id = None;
        }
        input.set_targets(targets);
    }
    let store = store.inner().clone();
    let automation = blocking(move || store.save(id.as_deref(), input, now_millis())).await?;
    scheduler.wake();
    Ok(automation)
}

/// The built-in templates that are, or were, an automation.
#[tauri::command]
pub async fn list_registered_templates(
    store: State<'_, Arc<AutomationStore>>,
) -> AppResult<Vec<String>> {
    Ok(store.registered_templates())
}

/// Records that the automation with a template's prompt is that template's, and returns it.
#[tauri::command]
pub async fn link_automation_template(
    template: String,
    prompt: String,
    store: State<'_, Arc<AutomationStore>>,
) -> AppResult<Option<Automation>> {
    let store = store.inner().clone();
    blocking(move || store.link_template(&template, &prompt)).await
}

/// Makes a built-in template an automation unless it was one before, which answers `None`.
#[tauri::command]
pub async fn register_automation_template(
    template: String,
    input: AutomationInput,
    store: State<'_, Arc<AutomationStore>>,
    workspace: State<'_, WorkspaceState>,
    providers: State<'_, Arc<Providers>>,
    scheduler: State<'_, Scheduler>,
) -> AppResult<Option<Automation>> {
    providers.check_model(&input.model, &[])?;
    check_effort(&input.effort)?;
    {
        let workspace = workspace.lock()?;
        for target in input.targets() {
            let worktree_id = target.worktree_id.as_deref();
            scheduler::check_folder(&workspace, &target.project_id, worktree_id)?;
        }
    }
    let store = store.inner().clone();
    let now = now_millis();
    let automation = blocking(move || store.register_template(&template, input, now)).await?;
    scheduler.wake();
    Ok(automation)
}

/// Also stops its running turn and deletes the threads it made, whose ids it returns. A thread
/// of the user's that it ran in stays.
#[tauri::command]
pub async fn delete_automation(
    id: String,
    store: State<'_, Arc<AutomationStore>>,
    workspace: State<'_, WorkspaceState>,
    turns: State<'_, TurnRegistry>,
    scheduler: State<'_, Scheduler>,
) -> AppResult<Vec<String>> {
    let store = store.inner().clone();
    // Deleted first: a run that has no turn yet sees it is gone and doesn't start one.
    let gone = blocking(move || store.delete(&id)).await?;
    stop_runs(&turns, std::slice::from_ref(&gone));
    // The automation is gone, so a failure from here on is only logged.
    let threads = workspace.lock().and_then(|mut workspace| {
        // Stopped under the lock, so none of them saves in between.
        let threads = workspace.delete_automation_threads(&gone.id)?;
        for id in &threads {
            turns.stop_thread(id);
        }
        Ok(threads)
    });
    scheduler.wake();
    Ok(threads.unwrap_or_else(|e| {
        log::error!("could not delete the threads of a deleted automation: {e}");
        Vec::new()
    }))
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
        check_any_folder(&*workspace.lock()?, &store.placed(&id)?.targets())?;
    }
    let store = store.inner().clone();
    let automation = blocking(move || store.set_paused(&id, paused, now_millis())).await?;
    scheduler.wake();
    Ok(automation)
}

/// Sets the automations that run after this one, in order.
#[tauri::command]
pub async fn set_automation_links(
    id: String,
    links: Vec<String>,
    store: State<'_, Arc<AutomationStore>>,
) -> AppResult<Automation> {
    let store = store.inner().clone();
    blocking(move || store.set_links(&id, links, now_millis())).await
}

/// Runs it now in every folder that is free, a draft too, and leaves its schedule alone.
/// Returns once the runs are started.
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
    let automation = store.placed(&id)?;
    let model = automation.model.as_str();
    providers.check_model(model, &[Some(model)])?;
    check_effort(&automation.effort)?;
    let targets = automation.targets();
    check_any_folder(&*workspace.lock()?, &targets)?;
    let busy: Vec<String> = targets
        .into_iter()
        .filter(|t| {
            let thread_id = t.thread_id.as_deref().filter(|_| automation.reuse_thread);
            thread_id.is_some_and(|id| turns.is_running(id))
        })
        .map(|t| t.project_id)
        .collect();
    let starting = store.inner().clone();
    let (started, runs) =
        blocking(move || starting.start_manual(&id, &busy, now_millis())).await?;
    scheduler.send_changed(&store, &started.id);
    // As it is saved, which is what the webview keeps.
    let saved = store.get(&started.id)?;
    for run in runs {
        match run.status {
            RunStatus::Running => scheduler::launch(&app, started.clone(), run),
            status => scheduler::ended(&app, &started.id, &run.id, status, run.detail.as_deref()),
        }
    }
    Ok(saved)
}

/// With none of its folders there, there is nothing to run. Else a missing one fails alone.
fn check_any_folder(workspace: &WorkspaceStore, targets: &[AutomationTarget]) -> AppResult<()> {
    let mut checks = targets
        .iter()
        .map(|t| scheduler::check_folder(workspace, &t.project_id, t.worktree_id.as_deref()));
    if let Some(Err(why)) = checks.next() {
        if checks.all(|check| check.is_err()) {
            return Err(why);
        }
    }
    Ok(())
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

/// Takes a removed project out of the automations. The removal is done, so a failure here is
/// only logged.
pub(crate) fn forget_project(app: &AppHandle, project_id: &str) {
    match app
        .state::<Arc<AutomationStore>>()
        .forget_project(project_id)
    {
        Ok(forgotten) => tell_forgotten(app, forgotten),
        Err(e) => log::error!("could not take a removed project out of the automations: {e}"),
    }
}

/// The same for a removed worktree.
pub(crate) fn forget_worktree(app: &AppHandle, worktree_id: &str) {
    match app
        .state::<Arc<AutomationStore>>()
        .forget_worktree(worktree_id)
    {
        Ok(forgotten) => tell_forgotten(app, forgotten),
        Err(e) => log::error!("could not take a removed worktree out of the automations: {e}"),
    }
}

/// Stops the runs that were in the removed folder and tells the webview what is left.
fn tell_forgotten(app: &AppHandle, forgotten: Forgotten) {
    let turns = app.state::<TurnRegistry>();
    stop_runs(&turns, &forgotten.removed);
    for thread_id in &forgotten.stopped {
        turns.stop(thread_id);
    }
    let scheduler = app.state::<Scheduler>();
    if !forgotten.removed.is_empty() {
        let ids = forgotten.removed.into_iter().map(|a| a.id).collect();
        scheduler.send(AutomationEvent::Removed { ids });
    }
    let store = app.state::<Arc<AutomationStore>>();
    for automation in forgotten.changed {
        scheduler.send_changed(&store, &automation.id);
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
