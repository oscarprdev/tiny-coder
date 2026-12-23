use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::models::{
    AttachmentInfo, AttachmentPreview, Message, MessageRole, Project, Provider, ThreadSummary,
    Thread, TurnEvent, Workspace, Worktree,
};
use crate::services::agent::{Agent, AgentRequest};
use crate::services::attachments::{infos, prompt_suffix, AttachmentStore, MAX_FILES};
use crate::services::builtin_skills::BuiltinSkills;
use crate::services::comments::{self, CommentInput};
use crate::services::custom_actions::{RunningActions, STOP_LIMIT};
use crate::services::git;
use crate::services::model_catalog::is_known_effort;
use crate::services::provider::{Permission, Providers};
use crate::services::references::{self, ReferenceInput};
use crate::services::skills;
use crate::services::turns::TurnRegistry;
use crate::services::workspace::{new_id, now_millis};
use crate::state::{WorkspaceState, WorktreesDir};

const MAX_PROMPT_LEN: usize = 100_000;

/// What the user sends: the text, how the agent should run it, the files attached and
/// the code selected.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendRequest {
    pub thread_id: String,
    pub text: String,
    pub model: String,
    pub effort: String,
    pub permission: Permission,
    pub attachment_ids: Vec<String>,
    #[serde(default)]
    pub references: Vec<ReferenceInput>,
    #[serde(default)]
    pub comments: Vec<CommentInput>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendMessageResult {
    pub thread: ThreadSummary,
    /// The messages added by this call: the user's, then the agent's.
    pub messages: Vec<Message>,
}

#[tauri::command]
pub async fn get_workspace(workspace: State<'_, WorkspaceState>) -> AppResult<Workspace> {
    Ok(workspace.lock()?.snapshot())
}

/// Shows the native folder picker in Rust, so the webview never hands us a path.
/// Returns `None` when the user cancels.
#[tauri::command]
pub async fn open_project(
    app: AppHandle,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<Option<Project>> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Open Project")
            .blocking_pick_folder()
    })
    .await
    .map_err(AppError::internal)?;

    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|_| AppError::InvalidInput("Pick a folder on this Mac".into()))?;
    workspace.lock()?.add_project(&path).map(Some)
}

#[tauri::command]
pub async fn remove_project(
    project_id: String,
    workspace: State<'_, WorkspaceState>,
    actions: State<'_, Arc<RunningActions>>,
) -> AppResult<()> {
    let mut roots: Vec<String> = workspace
        .lock()?
        .snapshot()
        .worktrees
        .into_iter()
        .filter(|w| w.project_id == project_id)
        .map(|w| w.id)
        .collect();
    roots.push(project_id.clone());
    stop_actions(&actions, roots).await?;
    workspace.lock()?.remove_project(&project_id)
}

/// Stops the custom actions running in folders that are going away.
async fn stop_actions(actions: &Arc<RunningActions>, roots: Vec<String>) -> AppResult<()> {
    let actions = actions.clone();
    blocking(move || {
        actions.stop_roots(&roots, STOP_LIMIT);
        Ok(())
    })
    .await
}

/// The thread works on whatever branch its folder (project or worktree) has checked out.
#[tauri::command]
pub async fn create_thread(
    project_id: String,
    worktree_id: Option<String>,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<ThreadSummary> {
    workspace
        .lock()?
        .create_thread(&project_id, worktree_id.as_deref())
}

/// Renames a branch. Returns the new name.
#[tauri::command]
pub async fn rename_branch(
    project_id: String,
    from: String,
    to: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<String> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::rename_branch(&root, &from, &to)).await
}

/// Deletes a branch. Fails with `needsForce` when git says the
/// branch has unmerged commits and `force` is off.
#[tauri::command]
pub async fn delete_branch(
    project_id: String,
    branch: String,
    force: bool,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::delete_branch(&root, &branch, force)).await
}

/// Adds a worktree for `name` (a branch) under `~/.tiny-coder/worktrees`.
#[tauri::command]
pub async fn create_worktree(
    project_id: String,
    name: String,
    workspace: State<'_, WorkspaceState>,
    dirs: State<'_, WorktreesDir>,
) -> AppResult<Worktree> {
    let root = {
        let store = workspace.lock()?;
        store.project(&project_id)?;
        store.project_root(&project_id)?
    };
    let dir = dirs.0.join(&project_id);
    let name = name.trim().to_string();
    let branch = name.clone();
    let path = blocking(move || git::add_worktree(&root, &dir, &branch)).await?;
    workspace.lock()?.add_worktree(&project_id, &name, &path)
}

/// Refreshes what a new worktree starts from, so creating it does not wait for the network.
#[tauri::command]
pub async fn prepare_worktree(
    project_id: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::prepare_worktree(&root)).await
}

/// Fails with `needsForce` when the worktree has uncommitted work and `force` is off.
#[tauri::command]
pub async fn remove_worktree(
    worktree_id: String,
    force: bool,
    workspace: State<'_, WorkspaceState>,
    actions: State<'_, Arc<RunningActions>>,
) -> AppResult<()> {
    let (root, path) = {
        let store = workspace.lock()?;
        let worktree = store.worktree(&worktree_id)?;
        (
            store.project_root(&worktree.project_id)?,
            PathBuf::from(&worktree.path),
        )
    };
    // One still at work would write into the folder while it goes away.
    stop_actions(&actions, vec![worktree_id.clone()]).await?;
    blocking(move || git::remove_worktree(&root, &path, force)).await?;
    workspace.lock()?.forget_worktree(&worktree_id)
}

#[tauri::command]
pub async fn rename_thread(
    thread_id: String,
    title: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<ThreadSummary> {
    workspace.lock()?.rename_thread(&thread_id, &title)
}

#[tauri::command]
pub async fn delete_thread(
    thread_id: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    workspace.lock()?.delete_thread(&thread_id)
}

#[tauri::command]
pub async fn get_thread_messages(
    thread_id: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<Vec<Message>> {
    Ok(workspace.lock()?.thread(&thread_id)?.messages.clone())
}

#[tauri::command]
pub async fn set_thread_model(
    thread_id: String,
    model: String,
    workspace: State<'_, WorkspaceState>,
    providers: State<'_, Arc<Providers>>,
) -> AppResult<ThreadSummary> {
    let mut store = workspace.lock()?;
    check_model(&providers, &model, store.thread(&thread_id)?)?;
    store.set_thread_model(&thread_id, &model)
}

#[tauri::command]
pub async fn set_thread_effort(
    thread_id: String,
    effort: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<ThreadSummary> {
    check_effort(&effort)?;
    workspace.lock()?.set_thread_effort(&thread_id, &effort)
}

#[tauri::command]
pub async fn set_thread_permission(
    thread_id: String,
    permission: Permission,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<ThreadSummary> {
    workspace.lock()?.set_thread_permission(&thread_id, permission)
}

fn check_effort(effort: &str) -> AppResult<()> {
    if is_known_effort(effort) {
        Ok(())
    } else {
        Err(AppError::InvalidInput("Unknown effort level".into()))
    }
}

/// The provider that runs `model`, if this thread may use it.
fn check_model(providers: &Providers, model: &str, thread: &Thread) -> AppResult<Provider> {
    providers.check_model(
        model,
        &[thread.model.as_deref(), thread.turn_model.as_deref()],
    )
}

/// Whether another provider ran the thread's last turn. Its session is of no use to `provider`:
/// only the one that made it has it.
fn ran_elsewhere(thread: &Thread, provider: Provider) -> bool {
    let last = thread.turn_model.as_deref();
    last.is_some_and(|last| Provider::of_model(last) != Some(provider))
}

/// Shows the native file picker in Rust and copies the picks into the attachments
/// folder, so the webview only ever sees ids. At most `limit` files; empty when cancelled.
#[tauri::command]
pub async fn pick_attachments(
    limit: usize,
    app: AppHandle,
    attachments: State<'_, Arc<AttachmentStore>>,
) -> AppResult<Vec<AttachmentInfo>> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Add context")
            .blocking_pick_files()
    })
    .await
    .map_err(AppError::internal)?;
    let Some(picked) = picked else {
        return Ok(Vec::new());
    };
    let paths: Vec<PathBuf> = picked
        .into_iter()
        .filter_map(|p| p.into_path().ok())
        .take(limit.min(MAX_FILES))
        .collect();
    let store = attachments.inner().clone();
    blocking(move || store.add(&paths)).await
}

/// Runs one turn. The user's message is saved before the agent starts; the reply
/// text arrives on `on_event` while it is written, and the saved messages come back
/// when the turn ends.
#[tauri::command]
// Every argument past the request is injected state.
#[allow(clippy::too_many_arguments)]
pub async fn send_message(
    request: SendRequest,
    on_event: Channel<TurnEvent>,
    workspace: State<'_, WorkspaceState>,
    agent: State<'_, Agent>,
    attachments: State<'_, Arc<AttachmentStore>>,
    turns: State<'_, TurnRegistry>,
    providers: State<'_, Arc<Providers>>,
    builtins: State<'_, Arc<BuiltinSkills>>,
) -> AppResult<SendMessageResult> {
    let SendRequest {
        thread_id,
        text,
        model,
        effort,
        permission,
        attachment_ids,
        references: reference_inputs,
        comments: comment_inputs,
    } = request;
    let provider = check_model(&providers, &model, workspace.lock()?.thread(&thread_id)?)?;
    check_effort(&effort)?;
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err(AppError::InvalidInput("Write a message first".into()));
    }
    if text.len() > MAX_PROMPT_LEN {
        return Err(AppError::InvalidInput("That message is too long".into()));
    }

    let code_refs = references::check(&reference_inputs)?;
    let comment_refs = comments::check(&comment_inputs)?;
    let files = attachments.resolve(&attachment_ids)?;
    let extra_dirs = if files.is_empty() {
        Vec::new()
    } else {
        vec![attachments.dir().to_path_buf()]
    };

    // Copy what the agent needs, then release the lock while it works. A thread in a
    // worktree runs there, not in the project folder.
    let (thread, project, cwd) = {
        let store = workspace.lock()?;
        let mut thread = store.thread(&thread_id)?.without_messages();
        if ran_elsewhere(&thread, provider) {
            thread.set_session(None);
        }
        let project = store.project(&thread.project_id)?.clone();
        let folder_id = thread.worktree_id.as_deref().unwrap_or(&thread.project_id);
        let cwd = store.project_root(folder_id)?;
        (thread, project, cwd)
    };

    let user_message = Message {
        id: new_id(),
        role: MessageRole::User,
        text: text.clone(),
        created_at: now_millis(),
        references: code_refs.clone(),
        comments: comment_refs,
        attachments: infos(&files),
        step: None,
        duration_ms: None,
        model: None,
    };
    // Registered before the message is saved, so a stop from now on reaches this turn, and
    // until the reply is.
    let turn = turns.begin(&thread_id);
    // A thread that last ran with another model shows a divider before this message.
    let mut saved = Vec::new();
    if thread
        .turn_model
        .as_deref()
        .is_some_and(|last| last != model)
    {
        saved.push(Message {
            id: new_id(),
            role: MessageRole::Model,
            text: providers.of(provider).catalog.name(&model),
            created_at: now_millis(),
            references: Vec::new(),
            comments: Vec::new(),
            attachments: Vec::new(),
            step: None,
            duration_ms: None,
            model: Some(model.clone()),
        });
    }
    saved.push(user_message.clone());
    workspace
        .lock()?
        .append_messages(&thread_id, saved.clone(), &model, &effort, permission, None)?;
    // The agent can run for minutes; keep it off the async runtime.
    let agent = agent.0.clone();
    let prompt = format!(
        "{text}{}{}{}",
        references::prompt_suffix(&code_refs, &reference_inputs),
        comments::prompt_suffix(&comment_inputs),
        prompt_suffix(&files)
    );
    let turn_model = model.clone();
    let turn_effort = effort.clone();
    let turn_cancel = turn.cancel.clone();
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let shipped = builtins.of(provider).list();
    let joined = tauri::async_runtime::spawn_blocking(move || {
        // Only the user's own text asks for skills, never the code or comments sent with it.
        let requested = skills::requested(&text, provider, &cwd, home.as_deref(), &shipped);
        agent.respond(
            AgentRequest {
                project: &project,
                cwd: &cwd,
                thread: &thread,
                prompt: &prompt,
                provider,
                model: &turn_model,
                effort: &turn_effort,
                permission,
                extra_dirs: &extra_dirs,
                skills: &requested,
                cancel: &turn_cancel,
            },
            // A closed channel only means nobody is watching; the turn still finishes.
            &mut |event| {
                let _ = on_event.send(event);
            },
        )
    })
    .await;
    let reply = joined.map_err(AppError::internal)??;

    let thread = workspace.lock()?.append_messages(
        &thread_id,
        reply.messages.clone(),
        &model,
        &effort,
        permission,
        reply.session,
    )?;
    let mut messages = saved;
    messages.extend(reply.messages);
    Ok(SendMessageResult { thread, messages })
}

/// What `summarize_thread` needs: the thread and how the agent runs, like a normal turn.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummarizeRequest {
    pub thread_id: String,
    pub model: String,
    pub effort: String,
    pub permission: Permission,
}

/// The `/compact` run that makes the summary. Relies on the CLI handling it in print mode.
const COMPACT_PROMPT: &str = "/compact";
const SUMMARIZING: &str = "Summarizing thread...";
const SUMMARIZED: &str = "Summarized thread";

/// The `summarize` command: runs `/compact` in the thread's session, streaming like a turn.
/// Saves a "Summarizing thread..." divider first, "Summarized thread" once the session moved
/// on; a failed run drops the divider and saves the error instead.
#[tauri::command]
pub async fn summarize_thread(
    request: SummarizeRequest,
    on_event: Channel<TurnEvent>,
    workspace: State<'_, WorkspaceState>,
    agent: State<'_, Agent>,
    turns: State<'_, TurnRegistry>,
    providers: State<'_, Arc<Providers>>,
) -> AppResult<ThreadSummary> {
    let SummarizeRequest {
        thread_id,
        model,
        effort,
        permission,
    } = request;
    let provider = check_model(&providers, &model, workspace.lock()?.thread(&thread_id)?)?;
    check_effort(&effort)?;
    if provider != Provider::Claude {
        return Err(AppError::InvalidInput("Commands need Claude Code".into()));
    }

    let (thread, project, cwd) = {
        let store = workspace.lock()?;
        let thread = store.thread(&thread_id)?.without_messages();
        if thread.session_id.is_none() {
            return Err(AppError::InvalidInput("Nothing to summarize yet".into()));
        }
        // The model picked since may be Claude's.
        if ran_elsewhere(&thread, provider) {
            return Err(AppError::InvalidInput(
                "Only a conversation with Claude Code can be summarized".into(),
            ));
        }
        let project = store.project(&thread.project_id)?.clone();
        let folder_id = thread.worktree_id.as_deref().unwrap_or(&thread.project_id);
        let cwd = store.project_root(folder_id)?;
        (thread, project, cwd)
    };

    let turn = turns.begin(&thread_id);
    let divider = Message {
        id: new_id(),
        role: MessageRole::Summary,
        text: SUMMARIZING.into(),
        created_at: now_millis(),
        references: Vec::new(),
        comments: Vec::new(),
        attachments: Vec::new(),
        step: None,
        duration_ms: None,
        model: None,
    };
    workspace.lock()?.append_messages(
        &thread_id,
        vec![divider.clone()],
        &model,
        &effort,
        permission,
        None,
    )?;
    let agent = agent.0.clone();
    let (turn_model, turn_effort) = (model.clone(), effort.clone());
    let turn_cancel = turn.cancel.clone();
    let joined = tauri::async_runtime::spawn_blocking(move || {
        agent.respond(
            AgentRequest {
                project: &project,
                cwd: &cwd,
                thread: &thread,
                prompt: COMPACT_PROMPT,
                provider,
                model: &turn_model,
                effort: &turn_effort,
                permission,
                extra_dirs: &[],
                skills: &[],
                cancel: &turn_cancel,
            },
            &mut |event| {
                let _ = on_event.send(event);
            },
        )
    })
    .await;
    let reply = match joined.map_err(AppError::internal) {
        Ok(Ok(reply)) => reply,
        Ok(Err(e)) | Err(e) => {
            // Never leave "Summarizing thread..." behind.
            workspace
                .lock()?
                .finish_summary(&thread_id, &divider.id, SUMMARIZED, Vec::new(), None)?;
            return Err(e);
        }
    };

    workspace.lock()?.finish_summary(
        &thread_id,
        &divider.id,
        SUMMARIZED,
        reply.messages,
        // A stopped or failed run has a session too, but no summary.
        reply.session.filter(|_| reply.completed),
    )
}

/// The `clean` command: stops the thread's turn, then forgets its messages and session.
#[tauri::command]
pub async fn clean_thread(
    thread_id: String,
    workspace: State<'_, WorkspaceState>,
    turns: State<'_, TurnRegistry>,
) -> AppResult<ThreadSummary> {
    turns.stop(&thread_id);
    workspace.lock()?.clear_thread(&thread_id)
}

/// What a card shows for an attached file: read in Rust by id, never a path.
#[tauri::command]
pub async fn preview_attachment(
    id: String,
    attachments: State<'_, Arc<AttachmentStore>>,
) -> AppResult<AttachmentPreview> {
    let store = attachments.inner().clone();
    blocking(move || Ok(store.preview(&id))).await
}

/// Stops the thread's running turn: the reply so far is saved, then "Stopped".
#[tauri::command]
pub fn stop_turn(thread_id: String, turns: State<'_, TurnRegistry>) {
    turns.stop(&thread_id);
}
