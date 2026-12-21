use tauri::State;

use crate::error::{AppError, AppResult};
use crate::models::{FileMatch, TextMatch};
use crate::services::search;
use crate::state::WorkspaceState;

const FILE_LIMIT: usize = 60;
const TEXT_LIMIT: usize = 200;

/// Fuzzy file-name search inside one project.
#[tauri::command]
pub async fn search_files(
    project_id: String,
    query: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<Vec<FileMatch>> {
    let root = workspace.project_root(&project_id)?;
    tauri::async_runtime::spawn_blocking(move || search::search_files(&root, &query, FILE_LIMIT))
        .await
        .map_err(AppError::internal)?
}

/// Case-insensitive text search across a project's files.
#[tauri::command]
pub async fn search_text(
    project_id: String,
    query: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<Vec<TextMatch>> {
    let root = workspace.project_root(&project_id)?;
    tauri::async_runtime::spawn_blocking(move || search::search_text(&root, &query, TEXT_LIMIT))
        .await
        .map_err(AppError::internal)?
}
