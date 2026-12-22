use serde::Serialize;
use tauri::State;

use crate::error::AppResult;
use crate::models::Profile;
use crate::state::ProfileState;

/// The profile plus whether this build signs in to GitHub in the browser. Otherwise it
/// connects through the GitHub CLI.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileView {
    #[serde(flatten)]
    pub profile: Profile,
    pub github_configured: bool,
}

pub fn view(profile: Profile) -> ProfileView {
    ProfileView {
        profile,
        github_configured: crate::services::github::client_id().is_some(),
    }
}

#[tauri::command]
pub async fn get_profile(profile: State<'_, ProfileState>) -> AppResult<ProfileView> {
    Ok(view(profile.lock()?.get()))
}

#[tauri::command]
pub async fn update_profile(
    name: String,
    email: String,
    profile: State<'_, ProfileState>,
) -> AppResult<ProfileView> {
    let updated = profile.lock()?.update(&name, &email)?;
    Ok(view(updated))
}
