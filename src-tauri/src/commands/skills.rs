use tauri::{AppHandle, Manager, State};

use crate::error::AppResult;
use crate::models::{Provider, Skill};
use crate::services::skills;
use crate::state::WorkspaceState;

use super::blocking;

/// The skills the thread's provider offers in a folder (project or worktree) and in the home folder.
#[tauri::command]
pub async fn list_skills(
    project_id: String,
    model: String,
    app: AppHandle,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<Vec<Skill>> {
    let root = workspace.project_root(&project_id)?;
    let home = app.path().home_dir().ok();
    let provider = Provider::of_model(&model);
    blocking(move || Ok(skills::list(provider, &root, home.as_deref()))).await
}

/// The markdown of one of those skills, without its frontmatter. It takes a name, never a path.
#[tauri::command]
pub async fn read_skill(
    project_id: String,
    model: String,
    name: String,
    app: AppHandle,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<String> {
    let root = workspace.project_root(&project_id)?;
    let home = app.path().home_dir().ok();
    let provider = Provider::of_model(&model);
    blocking(move || skills::read_body(provider, &root, home.as_deref(), &name)).await
}
