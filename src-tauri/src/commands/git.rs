use tauri::State;

use crate::error::{AppError, AppResult};
use crate::models::{FileDiff, GitOverview};
use crate::services::git;
use crate::state::WorkspaceState;

/// Runs blocking git work off the async runtime threads.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(AppError::internal)?
}

#[tauri::command]
pub async fn git_overview(
    project_id: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<GitOverview> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::overview(&root)).await
}

#[tauri::command]
pub async fn git_diff(
    project_id: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<Vec<FileDiff>> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::diff(&root)).await
}

#[tauri::command]
pub async fn git_switch_branch(
    project_id: String,
    branch: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::switch_branch(&root, &branch)).await
}

#[tauri::command]
pub async fn git_create_branch(
    project_id: String,
    name: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::create_branch(&root, &name)).await
}

#[tauri::command]
pub async fn git_discard_file(
    project_id: String,
    path: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::discard_file(&root, &path)).await
}
