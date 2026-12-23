use std::sync::Arc;

use tauri::State;

use super::blocking;
use crate::error::AppResult;
use crate::models::{McpServer, McpServers};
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
