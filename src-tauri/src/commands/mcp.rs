use std::sync::Arc;

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::models::{McpServer, McpServers, McpSignInResult};
use crate::scheduler::Scheduler;
use crate::services::bots::{BotStore, Bots};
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

/// Disconnects a server. One of the user's is deleted. No bot keeps it.
#[tauri::command]
pub async fn mcp_remove(
    id: String,
    mcp: State<'_, Arc<Mcp>>,
    bots: State<'_, Arc<Bots>>,
    scheduler: State<'_, Scheduler>,
) -> AppResult<()> {
    let mcp = mcp.inner().clone();
    let saved = bots.inner().clone();
    let changed = blocking(move || remove_server(&mcp, &saved.store, &id)).await?;
    for bot in changed {
        scheduler.send_bot(&bots.store, &bot);
    }
    Ok(())
}

/// Removes the server once no bot has it. Returns the bots that changed.
fn remove_server(mcp: &Mcp, bots: &BotStore, id: &str) -> AppResult<Vec<String>> {
    // The bots first: a new server may get the id, and one kept by a bot would be its grant.
    let changed = bots.forget_server(id)?;
    mcp.remove(id)?;
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::services::secrets::MemorySecrets;
    use crate::services::workspace::new_id;

    #[test]
    fn a_server_stays_while_the_bots_cannot_be_saved() {
        let dir = std::env::temp_dir().join(format!("tiny-coder-mcp-{}", new_id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("mcp.json"),
            r#"{"custom": [{"id": "wiki", "title": "Wiki", "url": "https://wiki.test", "hasKey": false}]}"#,
        )
        .unwrap();
        fs::write(
            dir.join("bots.json"),
            r#"[{"id": "b", "name": "Bot", "instructions": "", "model": "sonnet", "effort": "high",
                "projects": [], "servers": ["wiki"], "threadId": null, "createdAt": 1, "updatedAt": 1}]"#,
        )
        .unwrap();
        let mcp = Mcp::load(dir.join("mcp.json"), Arc::new(MemorySecrets::default()));
        let bots = BotStore::load(dir.join("bots.json")).unwrap();
        let listed = || mcp.list().servers.iter().any(|s| s.id == "wiki");
        // Where the store writes first.
        fs::create_dir(dir.join("bots.json.tmp")).unwrap();

        assert!(remove_server(&mcp, &bots, "wiki").is_err());
        assert!(listed());

        fs::remove_dir(dir.join("bots.json.tmp")).unwrap();
        assert_eq!(remove_server(&mcp, &bots, "wiki").unwrap(), ["b"]);
        assert!(!listed());
        fs::remove_dir_all(dir).unwrap();
    }
}
