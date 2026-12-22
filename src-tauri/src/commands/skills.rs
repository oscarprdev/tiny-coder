use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use crate::error::AppResult;
use crate::models::{Provider, Skill};
use crate::services::builtin_skills::BuiltinSkills;
use crate::services::skills;
use crate::state::WorkspaceState;

use super::blocking;

/// The skills the thread's provider offers in a folder (project or worktree), in the home folder
/// and built in. The built-in ones are those last read: this never asks the CLI.
#[tauri::command]
pub async fn list_skills(
    project_id: String,
    model: String,
    app: AppHandle,
    workspace: State<'_, WorkspaceState>,
    builtins: State<'_, Arc<BuiltinSkills>>,
) -> AppResult<Vec<Skill>> {
    let root = workspace.project_root(&project_id)?;
    let home = app.path().home_dir().ok();
    let provider = Provider::of_model(&model);
    let shipped = builtins.of(provider).list();
    blocking(move || Ok(skills::list(provider, &root, home.as_deref(), &shipped))).await
}

/// `list_skills` after asking the provider's CLI for its built-in ones again. The catalog
/// throttles it, so calling each time the menu opens is cheap.
#[tauri::command]
pub async fn refresh_skills(
    project_id: String,
    model: String,
    app: AppHandle,
    workspace: State<'_, WorkspaceState>,
    builtins: State<'_, Arc<BuiltinSkills>>,
) -> AppResult<Vec<Skill>> {
    let root = workspace.project_root(&project_id)?;
    let home = app.path().home_dir().ok();
    let provider = Provider::of_model(&model);
    let builtins = builtins.inner().clone();
    blocking(move || {
        let catalog = builtins.of(provider);
        catalog.refresh();
        Ok(skills::list(provider, &root, home.as_deref(), &catalog.list()))
    })
    .await
}

/// The markdown of one of those skills, without its frontmatter. It takes a name, never a path.
#[tauri::command]
pub async fn read_skill(
    project_id: String,
    model: String,
    name: String,
    app: AppHandle,
    workspace: State<'_, WorkspaceState>,
    builtins: State<'_, Arc<BuiltinSkills>>,
) -> AppResult<String> {
    let root = workspace.project_root(&project_id)?;
    let home = app.path().home_dir().ok();
    let provider = Provider::of_model(&model);
    let shipped = builtins.of(provider).list();
    blocking(move || skills::read_body(provider, &root, home.as_deref(), &name, &shipped)).await
}
