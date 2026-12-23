use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::models::Forge;
use crate::services::connector::{ConnectionStatus, Connectors, SignInResult};
use crate::services::device_flow::DeviceFlowInfo;

#[tauri::command]
pub async fn connector_status(
    forge: Forge,
    connectors: State<'_, Connectors>,
) -> AppResult<ConnectionStatus> {
    let connector = connectors.of(forge);
    blocking(move || Ok(connector.status())).await
}

#[tauri::command]
pub async fn connector_connect_token(
    forge: Forge,
    host: String,
    token: String,
    connectors: State<'_, Connectors>,
) -> AppResult<ConnectionStatus> {
    let connector = connectors.of(forge);
    blocking(move || connector.connect_token(&host, &token)).await
}

/// Connects with the sign-in the forge's CLI has for `host`.
#[tauri::command]
pub async fn connector_connect_cli(
    forge: Forge,
    host: String,
    connectors: State<'_, Connectors>,
) -> AppResult<ConnectionStatus> {
    let connector = connectors.of(forge);
    blocking(move || connector.connect_cli(&host)).await
}

/// Asks for a sign-in code. The user types it on the verification page.
#[tauri::command]
pub async fn connector_sign_in_start(
    forge: Forge,
    host: String,
    connectors: State<'_, Connectors>,
) -> AppResult<DeviceFlowInfo> {
    let connector = connectors.of(forge);
    blocking(move || connector.start_sign_in(&host)).await
}

/// Waits for the user to finish in the browser.
#[tauri::command]
pub async fn connector_sign_in_wait(
    forge: Forge,
    connectors: State<'_, Connectors>,
) -> AppResult<SignInResult> {
    let connector = connectors.of(forge);
    blocking(move || connector.wait_sign_in()).await
}

#[tauri::command]
pub async fn connector_sign_in_cancel(
    forge: Forge,
    connectors: State<'_, Connectors>,
) -> AppResult<()> {
    connectors.of(forge).cancel_sign_in();
    Ok(())
}

/// Opens the verification page the forge returned, never a URL from the webview.
#[tauri::command]
pub async fn connector_sign_in_open(
    forge: Forge,
    app: AppHandle,
    connectors: State<'_, Connectors>,
) -> AppResult<()> {
    let uri = connectors.of(forge).verification_uri()?;
    app.opener()
        .open_url(uri, None::<&str>)
        .map_err(AppError::internal)
}

/// The URL is built in Rust from a checked host, never taken from the webview.
#[tauri::command]
pub async fn connector_open_token_page(
    forge: Forge,
    host: String,
    app: AppHandle,
    connectors: State<'_, Connectors>,
) -> AppResult<()> {
    let url = connectors.of(forge).token_page(&host)?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(AppError::internal)
}

#[tauri::command]
pub async fn connector_disconnect(
    forge: Forge,
    connectors: State<'_, Connectors>,
) -> AppResult<ConnectionStatus> {
    let connector = connectors.of(forge);
    blocking(move || connector.disconnect()).await
}
