use std::sync::Arc;

use tauri::State;

use super::blocking;
use crate::error::AppResult;
use crate::models::{ActionEnd, CustomAction};
use crate::services::custom_actions::{self, CustomActionStore, RunningActions, RUN_LIMIT};
use crate::state::WorkspaceState;

#[tauri::command]
pub async fn list_custom_actions(
    store: State<'_, Arc<CustomActionStore>>,
) -> AppResult<Vec<CustomAction>> {
    Ok(store.list())
}

/// Creates an action when there is no `id`, else changes that one.
#[tauri::command]
pub async fn save_custom_action(
    id: Option<String>,
    title: String,
    command: String,
    store: State<'_, Arc<CustomActionStore>>,
) -> AppResult<CustomAction> {
    let store = store.inner().clone();
    blocking(move || store.save(id.as_deref(), &title, &command)).await
}

/// Also stops its runs: without the action there is nothing left to stop them with.
#[tauri::command]
pub async fn delete_custom_action(
    id: String,
    store: State<'_, Arc<CustomActionStore>>,
    running: State<'_, Arc<RunningActions>>,
) -> AppResult<()> {
    let store = store.inner().clone();
    let running = running.inner().clone();
    blocking(move || {
        store.delete(&id)?;
        running.stop_action(&id);
        Ok(())
    })
    .await
}

/// Runs a saved action in the folder. The webview only names it: its command is read here.
#[tauri::command]
pub async fn run_custom_action(
    project_id: String,
    id: String,
    workspace: State<'_, WorkspaceState>,
    store: State<'_, Arc<CustomActionStore>>,
    running: State<'_, Arc<RunningActions>>,
) -> AppResult<ActionEnd> {
    let root = workspace.project_root(&project_id)?;
    let action = store.get(&id)?;
    let run = running.inner().begin(&project_id, &id)?;
    blocking(move || {
        let shell = custom_actions::user_shell();
        // `run` is dropped here, once the process is gone.
        custom_actions::run(&shell, &action.command, &root, &run.cancel, RUN_LIMIT)
    })
    .await
}

#[tauri::command]
pub fn stop_custom_action(project_id: String, id: String, running: State<'_, Arc<RunningActions>>) {
    running.stop(&project_id, &id);
}
