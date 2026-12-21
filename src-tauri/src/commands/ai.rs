use std::sync::Arc;

use tauri::State;

use crate::error::{AppError, AppResult};
use crate::models::{ClaudeStatus, ModelInfo};
use crate::services::claude::{self, ClaudeCli};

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
