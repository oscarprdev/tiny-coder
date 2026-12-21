use std::sync::Arc;

use serde::Serialize;

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::error::{AppError, AppResult};
use crate::models::{ClaudeStatus, GrokStatus, LinkInfo, ModelInfo};
use crate::services::claude::{self, ClaudeCli};
use crate::services::grok::{self, GrokAuth, GrokCli, LoginOutcome};
use crate::services::link_info::{is_openable_url, Links};

#[tauri::command]
pub async fn list_models() -> AppResult<Vec<ModelInfo>> {
    let mut models = claude::models();
    models.extend(grok::models());
    Ok(models)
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

/// Checks the local Grok CLI. It may start a login shell to find the binary, so it runs off the runtime.
#[tauri::command]
pub async fn get_grok_status(cli: State<'_, Arc<GrokCli>>) -> AppResult<GrokStatus> {
    let cli = cli.inner().clone();
    tauri::async_runtime::spawn_blocking(move || cli.status())
        .await
        .map_err(AppError::internal)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GrokLoginOutcome {
    Connected,
    Denied,
    Expired,
    Cancelled,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrokLoginResult {
    pub outcome: GrokLoginOutcome,
    pub status: GrokStatus,
}

/// Opens the browser sign-in and waits for it to end, then answers with how it ended and the
/// new status. A cancel or denial in the browser comes back as `denied`; nothing polls.
#[tauri::command]
pub async fn grok_login(
    cli: State<'_, Arc<GrokCli>>,
    auth: State<'_, Arc<GrokAuth>>,
) -> AppResult<GrokLoginResult> {
    let (cli, auth) = (cli.inner().clone(), auth.inner().clone());
    tauri::async_runtime::spawn_blocking(move || {
        let outcome = match auth.login(&cli)? {
            LoginOutcome::Connected => GrokLoginOutcome::Connected,
            LoginOutcome::Denied => GrokLoginOutcome::Denied,
            LoginOutcome::Expired => GrokLoginOutcome::Expired,
            LoginOutcome::Cancelled => GrokLoginOutcome::Cancelled,
        };
        Ok(GrokLoginResult {
            outcome,
            status: cli.status(),
        })
    })
    .await
    .map_err(AppError::internal)?
}

#[tauri::command]
pub async fn grok_cancel_login(auth: State<'_, Arc<GrokAuth>>) -> AppResult<()> {
    auth.cancel();
    Ok(())
}

/// Signs out of Grok and returns the new status.
#[tauri::command]
pub async fn grok_logout(cli: State<'_, Arc<GrokCli>>) -> AppResult<GrokStatus> {
    let cli = cli.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        cli.logout();
        cli.status()
    })
    .await
    .map_err(AppError::internal)
}
