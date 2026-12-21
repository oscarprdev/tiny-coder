use tauri::State;

use super::blocking;
use crate::error::AppResult;
use crate::models::{FileDiff, GitOverview, PullRequest};
use crate::services::git;
use crate::services::pulls::Pulls;
use crate::state::WorkspaceState;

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

/// Uncommitted work only, unlike `git_diff`, which also counts the branch's commits.
#[tauri::command]
pub async fn git_working_diff(
    project_id: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<Vec<FileDiff>> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::working_diff(&root)).await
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

// Commit, pull, push and rebase act on the checked-out branch; `branch` is the one
// the UI showed, and the call fails if the checkout moved to another since.

#[tauri::command]
pub async fn git_commit(
    project_id: String,
    branch: String,
    message: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::commit(&root, &branch, &message)).await
}

#[tauri::command]
pub async fn git_pull(
    project_id: String,
    branch: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::pull(&root, &branch)).await
}

#[tauri::command]
pub async fn git_push(
    project_id: String,
    branch: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::push(&root, &branch)).await
}

#[tauri::command]
pub async fn git_rebase(
    project_id: String,
    branch: String,
    onto: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::rebase(&root, &branch, &onto)).await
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

/// The pull requests opened from `branch`. Empty without a GitHub remote, and when GitHub
/// can't be reached or the repo is private.
#[tauri::command]
pub async fn git_pull_requests(
    project_id: String,
    branch: String,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<Vec<PullRequest>> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || Ok(provider.for_branch(&root, &branch).unwrap_or_default())).await
}
