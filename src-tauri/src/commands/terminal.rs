use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::services::terminal::{TerminalManager, TerminalOutput};
use crate::state::WorkspaceState;

const MAX_WRITE_BYTES: usize = 64 * 1024;

/// Starts a shell in the project root, with `input` typed at its first prompt. Output arrives on
/// `on_output` as raw bytes (an `ArrayBuffer` in JS); exit arrives as `{ "exit": true }`.
#[tauri::command]
pub async fn terminal_open(
    project_id: String,
    cols: u16,
    rows: u16,
    input: Option<String>,
    on_output: Channel,
    workspace: State<'_, WorkspaceState>,
    terminals: State<'_, TerminalManager>,
) -> AppResult<u32> {
    let root = workspace.project_root(&project_id)?;
    terminals.open(&root, cols, rows, input, move |output| match output {
        TerminalOutput::Data(bytes) => on_output.send(InvokeResponseBody::Raw(bytes)).is_ok(),
        TerminalOutput::Exit => on_output
            .send(InvokeResponseBody::Json(r#"{"exit":true}"#.to_string()))
            .is_ok(),
    })
}

#[tauri::command]
pub async fn terminal_write(
    id: u32,
    data: String,
    terminals: State<'_, TerminalManager>,
) -> AppResult<()> {
    if data.len() > MAX_WRITE_BYTES {
        return Err(AppError::InvalidInput("Input is too large".into()));
    }
    terminals.write(id, &data)
}

#[tauri::command]
pub async fn terminal_resize(
    id: u32,
    cols: u16,
    rows: u16,
    terminals: State<'_, TerminalManager>,
) -> AppResult<()> {
    terminals.resize(id, cols, rows)
}

#[tauri::command]
pub async fn terminal_close(id: u32, terminals: State<'_, TerminalManager>) -> AppResult<()> {
    terminals.close(id)
}
