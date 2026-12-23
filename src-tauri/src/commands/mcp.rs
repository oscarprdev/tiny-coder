use std::sync::Arc;

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::models::{McpServer, McpServers, McpSignInResult};
use crate::services::google_oauth::Client;
use crate::services::mcp::Mcp;

/// Every MCP server as last known, without asking them.
#[tauri::command]
pub async fn mcp_servers(mcp: State<'_, Arc<Mcp>>) -> AppResult<McpServers> {
    let mcp = mcp.inner().clone();
    blocking(move || Ok(mcp.list())).await
}

#[tauri::command]
pub async fn mcp_connect_key(
    id: String,
    key: String,
    mcp: State<'_, Arc<Mcp>>,
) -> AppResult<McpServer> {
    let mcp = mcp.inner().clone();
    blocking(move || mcp.connect_key(&id, &key)).await
}

/// Signs in to one of Google's servers in the browser and waits for it to end. Without a
/// `client_id` it uses the OAuth client given before.
#[tauri::command]
pub async fn mcp_connect_google(
    id: String,
    client_id: Option<String>,
    client_secret: Option<String>,
    app: AppHandle,
    mcp: State<'_, Arc<Mcp>>,
) -> AppResult<McpSignInResult> {
    let mcp = mcp.inner().clone();
    let client = client_id.map(|id| Client {
        id,
        secret: client_secret.unwrap_or_default(),
    });
    blocking(move || {
        mcp.connect_google(&id, client, |url| {
            let opener = app.opener();
            opener
                .open_url(url, None::<&str>)
                .map_err(AppError::internal)
        })
    })
    .await
}

#[tauri::command]
pub async fn mcp_cancel_google(mcp: State<'_, Arc<Mcp>>) -> AppResult<()> {
    mcp.cancel_google();
    Ok(())
}

/// Adds a server of the user's. `key` is empty for one that takes none.
#[tauri::command]
pub async fn mcp_add(
    title: String,
    url: String,
    key: String,
    mcp: State<'_, Arc<Mcp>>,
) -> AppResult<McpServer> {
    let mcp = mcp.inner().clone();
    blocking(move || mcp.add(&title, &url, &key)).await
}

/// Asks a connected server whether it still takes its key.
#[tauri::command]
pub async fn mcp_check(id: String, mcp: State<'_, Arc<Mcp>>) -> AppResult<McpServer> {
    let mcp = mcp.inner().clone();
    blocking(move || mcp.check(&id)).await
}

/// Disconnects a server. One of the user's is deleted.
#[tauri::command]
pub async fn mcp_remove(id: String, mcp: State<'_, Arc<Mcp>>) -> AppResult<()> {
    let mcp = mcp.inner().clone();
    blocking(move || mcp.remove(&id)).await
}
