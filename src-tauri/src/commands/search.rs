use tauri::State;

use crate::error::{AppError, AppResult};
use crate::models::{Definition, FileMatch, TextMatch};
use crate::services::{definition, search};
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

/// The project's files each name written in the chat may mean.
#[tauri::command]
pub async fn locate_files(
    project_id: String,
    names: Vec<String>,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<Vec<Vec<String>>> {
    let root = workspace.project_root(&project_id)?;
    tauri::async_runtime::spawn_blocking(move || search::locate_files(&root, &names))
        .await
        .map_err(AppError::internal)?
}

/// Where what was clicked in an open file is declared.
#[tauri::command]
pub async fn find_definition(
    project_id: String,
    path: String,
    text: String,
    line: u32,
    name: Option<String>,
    candidates: Vec<String>,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<Vec<Definition>> {
    let root = workspace.project_root(&project_id)?;
    let lookup = definition::Lookup {
        path,
        text,
        line,
        name,
        candidates,
    };
    tauri::async_runtime::spawn_blocking(move || definition::find_definition(&root, &lookup))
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
