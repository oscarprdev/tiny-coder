use std::sync::Arc;

use tauri::State;

use crate::error::AppResult;
use crate::models::FontFamily;
use crate::services::fonts::FontCatalog;

use super::blocking;

/// The font families installed on this machine.
#[tauri::command]
pub async fn list_fonts(catalog: State<'_, Arc<FontCatalog>>) -> AppResult<Vec<FontFamily>> {
    let catalog = catalog.inner().clone();
    blocking(move || Ok(catalog.list())).await
}
