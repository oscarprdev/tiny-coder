use std::sync::Arc;

use serde::Serialize;

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::models::{LinkInfo, ModelInfo, PlanUsage, Provider, ProviderStatus, UsageStats};
use crate::services::claude::ClaudeCli;
use crate::services::link_info::{is_openable_url, Links};
use crate::services::provider::{LoginOutcome, Providers};
use crate::services::usage::UsageStore;

/// The models known now, of every provider. Never asks a CLI.
#[tauri::command]
pub async fn list_models(providers: State<'_, Arc<Providers>>) -> AppResult<Vec<ModelInfo>> {
    Ok(providers.models())
}

/// Asks the providers for their models again and returns the whole list. Without `provider` each
/// catalog throttles it, so calling on every window focus is cheap; with one, that one is asked now.
#[tauri::command]
pub async fn refresh_models(
    provider: Option<Provider>,
    providers: State<'_, Arc<Providers>>,
) -> AppResult<Vec<ModelInfo>> {
    let providers = providers.inner().clone();
    blocking(move || {
        providers.refresh_models(provider);
        Ok(providers.models())
    })
    .await
}

/// The tokens every turn of the app used, per model.
#[tauri::command]
pub async fn get_usage(usage: State<'_, Arc<UsageStore>>) -> AppResult<UsageStats> {
    Ok(usage.get())
}

/// The subscription's limits as Claude Code reports them; `None` when it can't say.
#[tauri::command]
pub async fn get_plan_usage(
    cli: State<'_, Arc<ClaudeCli>>,
    providers: State<'_, Arc<Providers>>,
) -> AppResult<Option<PlanUsage>> {
    let (cli, providers) = (cli.inner().clone(), providers.inner().clone());
    blocking(move || Ok(cli.plan_usage(providers.claude.catalog.dir()))).await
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

/// Checks a provider's CLI and its sign-in. It may run the CLI, so it runs off the runtime.
#[tauri::command]
pub async fn provider_status(
    provider: Provider,
    providers: State<'_, Arc<Providers>>,
) -> AppResult<ProviderStatus> {
    let providers = providers.inner().clone();
    blocking(move || Ok(providers.of(provider).cli.status())).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginResult {
    pub outcome: LoginOutcome,
    pub status: ProviderStatus,
}

/// Opens the browser sign-in and waits for it to end, then answers with how it ended and the
/// new status. A cancel or denial in the browser comes back as `denied`; nothing polls.
#[tauri::command]
pub async fn provider_login(
    provider: Provider,
    providers: State<'_, Arc<Providers>>,
) -> AppResult<LoginResult> {
    let providers = providers.inner().clone();
    blocking(move || {
        let entry = providers.of(provider);
        Ok(LoginResult {
            outcome: entry.login()?,
            status: entry.cli.status(),
        })
    })
    .await
}

/// Ends a sign-in that is still waiting: its `provider_login` answers `cancelled`.
#[tauri::command]
pub async fn provider_cancel_login(
    provider: Provider,
    providers: State<'_, Arc<Providers>>,
) -> AppResult<()> {
    providers.of(provider).cancel_login();
    Ok(())
}

/// Signs out of a provider, ending a sign-in that still waits, and returns the new status.
#[tauri::command]
pub async fn provider_logout(
    provider: Provider,
    providers: State<'_, Arc<Providers>>,
) -> AppResult<ProviderStatus> {
    let providers = providers.inner().clone();
    blocking(move || {
        let entry = providers.of(provider);
        entry.logout()?;
        Ok(entry.cli.status())
    })
    .await
}
