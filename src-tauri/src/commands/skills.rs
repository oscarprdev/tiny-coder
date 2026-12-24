use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use crate::error::AppResult;
use crate::models::{Provider, Skill};
use crate::services::bots::Bots;
use crate::services::builtin_skills::BuiltinSkills;
use crate::services::skills;
use crate::state::WorkspaceState;

use super::blocking;

/// Whose skills a thread's composer offers. A model of a provider this version does not know can't
/// run, so until the user picks another one they are Claude's, like the rest of the composer.
fn provider_of(model: &str) -> Provider {
    Provider::of_model(model).unwrap_or(Provider::Claude)
}

/// The folder to look in. No project is the orchestrator's chat, which has a folder of the app's.
fn root_of(project_id: &str, workspace: &WorkspaceState, bots: &Bots) -> AppResult<PathBuf> {
    match project_id.is_empty() {
        true => Ok(bots.orchestrator_folder.path.clone()),
        false => workspace.project_root(project_id),
    }
}

/// The skills the thread's provider offers in a folder (project or worktree), in the home folder
/// and built in. The built-in ones are those last read: this never asks the CLI.
#[tauri::command]
pub async fn list_skills(
    project_id: String,
    model: String,
    app: AppHandle,
    workspace: State<'_, WorkspaceState>,
    builtins: State<'_, Arc<BuiltinSkills>>,
    bots: State<'_, Arc<Bots>>,
) -> AppResult<Vec<Skill>> {
    let root = root_of(&project_id, &workspace, &bots)?;
    let home = app.path().home_dir().ok();
    let provider = provider_of(&model);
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
    bots: State<'_, Arc<Bots>>,
) -> AppResult<Vec<Skill>> {
    let root = root_of(&project_id, &workspace, &bots)?;
    let home = app.path().home_dir().ok();
    let provider = provider_of(&model);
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
    bots: State<'_, Arc<Bots>>,
) -> AppResult<String> {
    let root = root_of(&project_id, &workspace, &bots)?;
    let home = app.path().home_dir().ok();
    let provider = provider_of(&model);
    let shipped = builtins.of(provider).list();
    blocking(move || skills::read_body(provider, &root, home.as_deref(), &name, &shipped)).await
}
