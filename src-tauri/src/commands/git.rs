use tauri::State;

use super::blocking;
use crate::error::AppResult;
use crate::models::{
    BranchChanges, GitOverview, GitSnapshot, MergeMethod, NewPullRequest, Pipeline, PullAction,
    PullRequest, PullRequestPlan, RerunTarget,
};
use crate::services::git;
use crate::services::pulls::{self, Pulls};
use crate::state::WorkspaceState;

/// Only the branch and its state, without the changes: what a sidebar row needs.
#[tauri::command]
pub async fn git_overview(
    project_id: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<GitOverview> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::overview(&root)).await
}

/// The overview plus every change, committed on the branch or not.
#[tauri::command]
pub async fn git_snapshot(
    project_id: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<GitSnapshot> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::snapshot(&root)).await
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

/// The pull requests opened from `branch`. Empty without a GitHub remote; an error when GitHub
/// can't be read, so the list keeps what it showed.
#[tauri::command]
pub async fn git_pull_requests(
    project_id: String,
    branch: String,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<Vec<PullRequest>> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.for_branch(&root, &branch)).await
}

/// What a pull request from the checked-out `branch` would start from, or why there can't be one.
#[tauri::command]
pub async fn git_pull_request_plan(
    project_id: String,
    branch: String,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<PullRequestPlan> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.plan(&root, &branch)).await
}

/// What a pull request from the checked-out `branch` into `base` would carry. `None` when
/// this machine can't compare them.
#[tauri::command]
pub async fn git_branch_changes(
    project_id: String,
    branch: String,
    base: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<Option<BranchChanges>> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::branch_changes(&root, &branch, &base)).await
}

/// Opens a pull request from the checked-out `branch`, pushing it first when needed.
#[tauri::command]
pub async fn git_create_pull_request(
    project_id: String,
    branch: String,
    pull: NewPullRequest,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || pulls::open(provider.as_ref(), &root, &branch, pull)).await
}

#[tauri::command]
pub async fn git_pull_request_action(
    project_id: String,
    number: u64,
    action: PullAction,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.act(&root, number, action)).await
}

/// Merges a pull request, unless its last commit is no longer the `sha` the user saw.
#[tauri::command]
pub async fn git_merge_pull_request(
    project_id: String,
    number: u64,
    method: MergeMethod,
    sha: String,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.merge(&root, number, method, &sha)).await
}

#[tauri::command]
pub async fn git_pipeline(
    project_id: String,
    number: u64,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<Pipeline> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.pipeline(&root, number)).await
}

#[tauri::command]
pub async fn git_rerun(
    project_id: String,
    target: RerunTarget,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.rerun(&root, target)).await
}
