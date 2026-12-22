use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::blocking;
use crate::commands::profile::{view, ProfileView};
use crate::error::{AppError, AppResult};
use crate::services::github::{self, DeviceFlowInfo, GithubAuth, WaitOutcome};
use crate::services::github_cli::{self, GithubCli};
use crate::state::ProfileState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GithubStatus {
    Connected,
    Denied,
    Expired,
    Cancelled,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubResult {
    pub status: GithubStatus,
    /// Set when `status` is `connected`.
    pub profile: Option<ProfileView>,
}

fn require_client_id() -> AppResult<String> {
    github::client_id()
        .ok_or_else(|| AppError::InvalidInput("GitHub sign-in isn't set up in this build".into()))
}

/// Asks GitHub for a sign-in code. The user types it on the verification page.
#[tauri::command]
pub async fn github_start(auth: State<'_, Arc<GithubAuth>>) -> AppResult<DeviceFlowInfo> {
    let client_id = require_client_id()?;
    let auth = auth.inner().clone();
    tauri::async_runtime::spawn_blocking(move || auth.start(&client_id))
        .await
        .map_err(AppError::internal)?
}

/// Opens the verification page GitHub returned, never a URL from the webview.
#[tauri::command]
pub async fn github_open_verification(
    app: AppHandle,
    auth: State<'_, Arc<GithubAuth>>,
) -> AppResult<()> {
    let uri = auth.verification_uri()?;
    app.opener()
        .open_url(uri, None::<&str>)
        .map_err(AppError::internal)
}

/// Waits for the user to finish in the browser, then saves the token and username.
#[tauri::command]
pub async fn github_wait(
    auth: State<'_, Arc<GithubAuth>>,
    profile: State<'_, ProfileState>,
) -> AppResult<GithubResult> {
    let client_id = require_client_id()?;
    let auth = auth.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || auth.wait(&client_id))
        .await
        .map_err(AppError::internal)??;
    let (status, profile) = match outcome {
        WaitOutcome::Authorized { token, login } => {
            let store = tauri::async_runtime::spawn_blocking(move || github::store_token(&token))
                .await
                .map_err(AppError::internal)?;
            store?;
            let updated = profile.lock()?.set_github_login(Some(login))?;
            (GithubStatus::Connected, Some(view(updated)))
        }
        WaitOutcome::Denied => (GithubStatus::Denied, None),
        WaitOutcome::Expired => (GithubStatus::Expired, None),
        WaitOutcome::Cancelled => (GithubStatus::Cancelled, None),
    };
    Ok(GithubResult { status, profile })
}

/// Connects with the account the local GitHub CLI is signed in to. The token is not saved.
#[tauri::command]
pub async fn github_connect_cli(profile: State<'_, ProfileState>) -> AppResult<ProfileView> {
    let (token, login) = blocking(|| {
        let token = GithubCli.token()?;
        let login = github::fetch_login(&token)?;
        Ok((token, login))
    })
    .await?;
    let updated = profile.lock()?.set_github_login(Some(login))?;
    github_cli::connect(Some(token));
    Ok(view(updated))
}

#[tauri::command]
pub async fn github_cancel(auth: State<'_, Arc<GithubAuth>>) -> AppResult<()> {
    auth.cancel();
    Ok(())
}

#[tauri::command]
pub async fn github_disconnect(profile: State<'_, ProfileState>) -> AppResult<ProfileView> {
    tauri::async_runtime::spawn_blocking(github::sign_out)
        .await
        .map_err(AppError::internal)??;
    let updated = profile.lock()?.set_github_login(None)?;
    Ok(view(updated))
}
