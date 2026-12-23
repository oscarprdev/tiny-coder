use std::sync::Arc;

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::services::gitlab::{self, Gitlab, GitlabStatus};

#[tauri::command]
pub async fn gitlab_status(gitlab: State<'_, Arc<Gitlab>>) -> AppResult<GitlabStatus> {
    let gitlab = gitlab.inner().clone();
    blocking(move || Ok(gitlab.status())).await
}

/// Without a token, connects with the sign-in `glab` has for `host`.
#[tauri::command]
pub async fn gitlab_connect(
    gitlab: State<'_, Arc<Gitlab>>,
    host: String,
    token: Option<String>,
) -> AppResult<GitlabStatus> {
    let gitlab = gitlab.inner().clone();
    blocking(move || gitlab.connect(&host, token.as_deref())).await
}

#[tauri::command]
pub async fn gitlab_disconnect(gitlab: State<'_, Arc<Gitlab>>) -> AppResult<GitlabStatus> {
    let gitlab = gitlab.inner().clone();
    blocking(move || gitlab.disconnect()).await
}

/// The URL is built here from a checked host, never taken from the webview.
#[tauri::command]
pub async fn gitlab_open_token_page(app: AppHandle, host: String) -> AppResult<()> {
    app.opener()
        .open_url(gitlab::token_page(&host)?, None::<&str>)
        .map_err(AppError::internal)
}
