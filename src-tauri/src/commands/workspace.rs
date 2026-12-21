use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::error::{AppError, AppResult};
use crate::models::{Message, MessageRole, Project, ThreadStatus, ThreadSummary, Workspace};
use crate::services::agent::{Agent, AgentRequest};
use crate::services::workspace::{new_id, now_millis};
use crate::state::WorkspaceState;

const MAX_PROMPT_LEN: usize = 100_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    pub name: String,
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

#[tauri::command]
pub async fn get_agent_info(agent: State<'_, Agent>) -> AppResult<AgentInfo> {
    Ok(AgentInfo {
        name: agent.0.display_name().to_string(),
    })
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
) -> AppResult<()> {
    workspace.lock()?.remove_project(&project_id)
}

#[tauri::command]
pub async fn create_thread(
    project_id: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<ThreadSummary> {
    workspace.lock()?.create_thread(&project_id)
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
pub async fn set_thread_status(
    thread_id: String,
    status: ThreadStatus,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<ThreadSummary> {
    workspace.lock()?.set_thread_status(&thread_id, status)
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
pub async fn send_message(
    thread_id: String,
    text: String,
    workspace: State<'_, WorkspaceState>,
    agent: State<'_, Agent>,
) -> AppResult<SendMessageResult> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err(AppError::InvalidInput("Write a message first".into()));
    }
    if text.len() > MAX_PROMPT_LEN {
        return Err(AppError::InvalidInput("That message is too long".into()));
    }

    // Copy what the agent needs, then release the lock while it works.
    let (thread, project) = {
        let store = workspace.lock()?;
        let thread = store.thread(&thread_id)?.clone();
        let project = store.project(&thread.project_id)?.clone();
        (thread, project)
    };

    let user_message = Message {
        id: new_id(),
        role: MessageRole::User,
        text,
        created_at: now_millis(),
    };
    let replies = agent.0.respond(AgentRequest {
        project: &project,
        thread: &thread,
        prompt: &user_message.text,
    })?;

    let mut messages = vec![user_message];
    messages.extend(replies);
    let thread = workspace
        .lock()?
        .append_messages(&thread_id, messages.clone())?;
    Ok(SendMessageResult { thread, messages })
}
