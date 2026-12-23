use tauri::State;

use crate::error::AppResult;
use crate::models::Profile;
use crate::state::ProfileState;

#[tauri::command]
pub async fn get_profile(profile: State<'_, ProfileState>) -> AppResult<Profile> {
    Ok(profile.lock()?.get())
}

#[tauri::command]
pub async fn update_profile(
    name: String,
    email: String,
    profile: State<'_, ProfileState>,
) -> AppResult<Profile> {
    let updated = profile.lock()?.update(&name, &email)?;
    Ok(updated)
}
