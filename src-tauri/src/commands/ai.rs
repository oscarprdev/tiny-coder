use std::sync::Arc;

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::error::{AppError, AppResult};
use crate::models::{ClaudeStatus, LinkInfo, ModelInfo};
use crate::services::claude::{self, ClaudeCli};
use crate::services::link_info::{is_openable_url, Links};

#[tauri::command]
pub async fn list_models() -> AppResult<Vec<ModelInfo>> {
    Ok(claude::models())
}

/// Checks the local Claude Code install and its sign-in. Spawns the CLI, so it runs off the runtime.
#[tauri::command]
pub async fn get_claude_status(cli: State<'_, Arc<ClaudeCli>>) -> AppResult<ClaudeStatus> {
    let cli = cli.inner().clone();
    tauri::async_runtime::spawn_blocking(move || cli.status())
        .await
        .map_err(AppError::internal)
}

/// Details for a link in the chat (a GitHub pull request, issue, commit or repo). `None`
/// for any other URL, without a request. Fails when GitHub can't be reached or the link
/// is private, and the card then falls back to what the URL itself says.
#[tauri::command]
pub async fn link_info(url: String, links: State<'_, Links>) -> AppResult<Option<LinkInfo>> {
    let provider = links.0.clone();
    tauri::async_runtime::spawn_blocking(move || provider.info(&url))
        .await
        .map_err(AppError::internal)?
}

/// Opens a web link from the chat in the default browser. Only http(s) URLs.
#[tauri::command]
pub async fn open_link(url: String, app: AppHandle) -> AppResult<()> {
    if !is_openable_url(&url) {
        return Err(AppError::InvalidInput("That link can't be opened".into()));
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(AppError::internal)
}
