use std::sync::Arc;

use tauri::ipc::Channel;
use tauri::{AppHandle, State};

use super::blocking;
use crate::error::AppResult;
use crate::project_watch;
use crate::models::{
    Forge,
    BranchChanges, Conversation, FileDiff, GitOverview, GitSnapshot, MergeMethod, NewPullRequest,
    PipelineGroup, PipelineRun, PullAction, PullCommit, PullEdit, PullField, PullRequest, PullRequestDetails, PullRequestOptions,
    PullRequestPlan, RunAction,
};
use crate::services::git;
use crate::services::gitlab::Gitlab;
use crate::services::pulls::{self, Pulls};
use crate::services::remote;
use crate::services::watcher::GitWatcher;
use crate::state::WorkspaceState;

/// Only the branch and its state, without the changes: what a sidebar row needs.
#[tauri::command]
pub async fn git_overview(
    project_id: String,
    workspace: State<'_, WorkspaceState>,
    gitlab: State<'_, Arc<Gitlab>>,
) -> AppResult<GitOverview> {
    let root = workspace.project_root(&project_id)?;
    let gitlab = gitlab.inner().clone();
    blocking(move || {
        let mut overview = git::overview(&root)?;
        overview.forge = remote::forge(&root, gitlab.host().as_deref());
        Ok(overview)
    })
    .await
}

/// The overview plus every change, committed on the branch or not.
#[tauri::command]
pub async fn git_snapshot(
    project_id: String,
    workspace: State<'_, WorkspaceState>,
    gitlab: State<'_, Arc<Gitlab>>,
) -> AppResult<GitSnapshot> {
    let root = workspace.project_root(&project_id)?;
    let gitlab = gitlab.inner().clone();
    blocking(move || {
        let mut snapshot = git::snapshot(&root)?;
        snapshot.overview.forge = remote::forge(&root, gitlab.host().as_deref());
        Ok(snapshot)
    })
    .await
}

/// Says on `on_change` that the folder's changes may have, until `git_unwatch` or the next watch.
/// One folder is watched at a time: the one on screen.
#[tauri::command]
pub async fn git_watch(
    project_id: String,
    on_change: Channel<()>,
    workspace: State<'_, WorkspaceState>,
    watcher: State<'_, Arc<GitWatcher>>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    let watcher = watcher.inner().clone();
    blocking(move || {
        watcher.watch(&root, move || {
            // It only fails once the webview is gone.
            let _ = on_change.send(());
        })
    })
    .await
}

#[tauri::command]
pub async fn git_unwatch(watcher: State<'_, Arc<GitWatcher>>) -> AppResult<()> {
    let watcher = watcher.inner().clone();
    blocking(move || {
        watcher.stop();
        Ok(())
    })
    .await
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
    app: AppHandle,
    branch: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::pull(&root, &branch)).await?;
    project_watch::nudge(&app, &project_id);
    Ok(())
}

/// Checks out the default branch, up to date with `origin`.
#[tauri::command]
pub async fn git_sync_default(
    project_id: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::sync_default(&root)).await
}

#[tauri::command]
pub async fn git_push(
    project_id: String,
    app: AppHandle,
    branch: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::push(&root, &branch)).await?;
    project_watch::nudge(&app, &project_id);
    Ok(())
}

#[tauri::command]
pub async fn git_force_push(
    project_id: String,
    app: AppHandle,
    branch: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::force_push(&root, &branch)).await?;
    project_watch::nudge(&app, &project_id);
    Ok(())
}

#[tauri::command]
pub async fn git_rebase(
    project_id: String,
    app: AppHandle,
    branch: String,
    onto: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::rebase(&root, &branch, &onto)).await?;
    project_watch::nudge(&app, &project_id);
    Ok(())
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

/// The pull requests opened from `branch`. Empty without a remote of a forge; an error when it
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

/// The pull request that merged the checked-out `branch`, `None` when it has work that is not merged.
#[tauri::command]
pub async fn git_merged_pull(
    project_id: String,
    branch: String,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<Option<u64>> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.merged(&root, &branch)).await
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

/// Opens a pull request from the checked-out `branch`, pushing it first when needed. Returns
/// what couldn't be set once it was open.
#[tauri::command]
pub async fn git_create_pull_request(
    project_id: String,
    app: AppHandle,
    branch: String,
    pull: NewPullRequest,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<Option<String>> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    let note = blocking(move || pulls::open(provider.as_ref(), &root, &branch, pull)).await?;
    project_watch::nudge(&app, &project_id);
    Ok(note)
}

/// Pull request `number` on its own, whatever branch is checked out.
#[tauri::command]
pub async fn git_pull_request_details(
    project_id: String,
    number: u64,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<PullRequestDetails> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.details(&root, number)).await
}

/// The commits of a pull request, oldest first.
#[tauri::command]
pub async fn git_pull_request_commits(
    project_id: String,
    number: u64,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<Vec<PullCommit>> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.commits(&root, number)).await
}

/// What one commit of a pull request changed, fetched first when it isn't on this machine.
#[tauri::command]
pub async fn git_commit_diff(
    project_id: String,
    number: u64,
    sha: String,
    workspace: State<'_, WorkspaceState>,
    gitlab: State<'_, Arc<Gitlab>>,
) -> AppResult<Vec<FileDiff>> {
    let root = workspace.project_root(&project_id)?;
    let gitlab = gitlab.inner().clone();
    blocking(move || match remote::forge(&root, gitlab.host().as_deref()) {
        Some(Forge::Gitlab) => git::merge_request_commit_diff(&root, number, &sha),
        _ => git::pull_commit_diff(&root, number, &sha),
    })
    .await
}

/// The people, labels and branches a pull request's fields can be set to.
#[tauri::command]
pub async fn git_pull_request_options(
    project_id: String,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<PullRequestOptions> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.options(&root)).await
}

/// Changes the title, description or base; what `edit` leaves unset stays.
#[tauri::command]
pub async fn git_edit_pull_request(
    project_id: String,
    number: u64,
    edit: PullEdit,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.edit(&root, number, edit)).await
}

/// Adds a reviewer, an assignee or a label, or takes it off.
#[tauri::command]
pub async fn git_set_pull_request_field(
    project_id: String,
    number: u64,
    field: PullField,
    name: String,
    on: bool,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.set_field(&root, number, field, &name, on)).await
}

/// Everything written on a pull request.
#[tauri::command]
pub async fn git_conversation(
    project_id: String,
    number: u64,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<Conversation> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.conversation(&root, number)).await
}

/// Writes on a pull request: a reply in `thread`, else a comment of its own. Returns what the
/// user has to know when nobody else can read it yet.
#[tauri::command]
pub async fn git_comment(
    project_id: String,
    number: u64,
    body: String,
    thread: Option<String>,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<Option<String>> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.comment(&root, number, &body, thread.as_deref())).await
}

/// Marks a thread of a pull request as resolved, or as open again.
#[tauri::command]
pub async fn git_resolve_thread(
    project_id: String,
    number: u64,
    thread: String,
    resolved: bool,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.resolve(&root, number, &thread, resolved)).await
}

#[tauri::command]
pub async fn git_pull_request_action(
    project_id: String,
    app: AppHandle,
    number: u64,
    action: PullAction,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.act(&root, number, action)).await?;
    project_watch::nudge(&app, &project_id);
    Ok(())
}

/// Merges a pull request, unless its last commit is no longer the `sha` the user saw.
#[tauri::command]
pub async fn git_merge_pull_request(
    project_id: String,
    app: AppHandle,
    number: u64,
    method: MergeMethod,
    sha: String,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.merge(&root, number, method, &sha)).await?;
    project_watch::nudge(&app, &project_id);
    Ok(())
}

#[tauri::command]
pub async fn git_pipelines(
    project_id: String,
    number: u64,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<Vec<PipelineRun>> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.pipelines(&root, number)).await
}

#[tauri::command]
pub async fn git_pipeline(
    project_id: String,
    number: u64,
    sha: String,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<Vec<PipelineGroup>> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.pipeline(&root, number, &sha)).await
}

#[tauri::command]
pub async fn git_run_action(
    project_id: String,
    action: RunAction,
    workspace: State<'_, WorkspaceState>,
    pulls: State<'_, Pulls>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    let provider = pulls.0.clone();
    blocking(move || provider.act_on_run(&root, action)).await
}
