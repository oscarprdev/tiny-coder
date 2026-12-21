use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::error::{AppError, AppResult};
use crate::models::{DirEntry, FileContent};
use crate::services::files;
use crate::state::WorkspaceState;

#[tauri::command]
pub async fn list_dir(
    project_id: String,
    path: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<Vec<DirEntry>> {
    let root = workspace.project_root(&project_id)?;
    tauri::async_runtime::spawn_blocking(move || files::list_dir(&root, &path))
        .await
        .map_err(AppError::internal)?
}

#[tauri::command]
pub async fn read_file(
    project_id: String,
    path: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<FileContent> {
    let root = workspace.project_root(&project_id)?;
    tauri::async_runtime::spawn_blocking(move || files::read_file(&root, &path))
        .await
        .map_err(AppError::internal)?
}

/// Shows a project file (or the project root when `path` is empty) in Finder.
#[tauri::command]
pub async fn reveal_in_finder(
    app: AppHandle,
    project_id: String,
    path: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    let full = files::resolve_existing(&root, &path)?;
    app.opener()
        .reveal_item_in_dir(full)
        .map_err(AppError::internal)
}

#[tauri::command]
pub async fn write_file(
    project_id: String,
    path: String,
    content: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    tauri::async_runtime::spawn_blocking(move || files::write_file(&root, &path, &content))
        .await
        .map_err(AppError::internal)?
}

#[tauri::command]
pub async fn create_file(
    project_id: String,
    path: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    tauri::async_runtime::spawn_blocking(move || files::create_file(&root, &path))
        .await
        .map_err(AppError::internal)?
}

#[tauri::command]
pub async fn create_folder(
    project_id: String,
    path: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    tauri::async_runtime::spawn_blocking(move || files::create_folder(&root, &path))
        .await
        .map_err(AppError::internal)?
}

#[tauri::command]
pub async fn rename_path(
    project_id: String,
    from: String,
    to: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    tauri::async_runtime::spawn_blocking(move || files::rename_path(&root, &from, &to))
        .await
        .map_err(AppError::internal)?
}

#[tauri::command]
pub async fn delete_path(
    project_id: String,
    path: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    tauri::async_runtime::spawn_blocking(move || files::delete_path(&root, &path))
        .await
        .map_err(AppError::internal)?
}
