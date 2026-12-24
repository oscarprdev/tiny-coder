use crate::error::{AppError, AppResult};

pub mod ai;
pub mod automations;
pub mod bots;
pub mod connectors;
pub mod custom_actions;
pub mod files;
pub mod fonts;
pub mod git;
pub mod mcp;
pub mod profile;
pub mod search;
pub mod skills;
pub mod terminal;
pub mod workspace;

/// Runs blocking git or filesystem work off the async runtime threads.
pub(crate) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(AppError::internal)?
}
