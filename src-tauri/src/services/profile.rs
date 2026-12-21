//! The local user profile, persisted as `profile.json` in the app data dir.
//! Plain Rust, no Tauri types.

use std::fs;
use std::path::PathBuf;

use crate::error::{AppError, AppResult};
use crate::models::Profile;

pub const DEFAULT_NAME: &str = "Default user";
const MAX_NAME_LEN: usize = 60;
const MAX_EMAIL_LEN: usize = 254;

pub struct ProfileStore {
    file: PathBuf,
    profile: Profile,
}

impl ProfileStore {
    /// Loads the profile from `file`, starting with defaults when it does not exist yet.
    pub fn load(file: PathBuf) -> AppResult<Self> {
        let profile = match fs::read_to_string(&file) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|e| {
                log::error!("profile file is corrupt, using defaults: {e}");
                Profile::default()
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Profile::default(),
            Err(e) => return Err(e.into()),
        };
        Ok(Self { file, profile })
    }

    fn save(&self) -> AppResult<()> {
        if let Some(dir) = self.file.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = self.file.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(&self.profile)?)?;
        fs::rename(&tmp, &self.file)?;
        Ok(())
    }

    pub fn get(&self) -> Profile {
        self.profile.clone()
    }

    /// Updates name and email. A blank name falls back to the default; a blank email clears it.
    pub fn update(&mut self, name: &str, email: &str) -> AppResult<Profile> {
        let email = email.trim();
        if !email.is_empty() {
            validate_email(email)?;
        }
        self.profile.name = clean_name(name);
        self.profile.email = email.to_string();
        self.save()?;
        Ok(self.get())
    }

    pub fn set_github_login(&mut self, login: Option<String>) -> AppResult<Profile> {
        self.profile.github_login = login;
        self.save()?;
        Ok(self.get())
    }
}

fn clean_name(name: &str) -> String {
    let name: String = name.trim().chars().take(MAX_NAME_LEN).collect();
    if name.is_empty() {
        DEFAULT_NAME.to_string()
    } else {
        name
    }
}

fn validate_email(email: &str) -> AppResult<()> {
    let invalid = || AppError::InvalidInput("Enter a valid email".into());
    if email.len() > MAX_EMAIL_LEN || email.chars().any(char::is_whitespace) {
        return Err(invalid());
    }
    match email.split_once('@') {
        Some((local, domain)) if !local.is_empty() && !domain.is_empty() && !domain.contains('@') => {
            Ok(())
        }
        _ => Err(invalid()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blank_name_falls_back_to_default() {
        assert_eq!(clean_name("   "), DEFAULT_NAME);
        assert_eq!(clean_name("  Ada "), "Ada");
    }

    #[test]
    fn email_needs_local_and_domain() {
        assert!(validate_email("ada@example.com").is_ok());
        assert!(validate_email("ada@").is_err());
        assert!(validate_email("@example.com").is_err());
        assert!(validate_email("ada example@x.com").is_err());
    }
}
