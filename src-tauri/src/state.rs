use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use crate::error::{AppError, AppResult};
use crate::services::profile::ProfileStore;
use crate::services::workspace::WorkspaceStore;

/// Where worktrees are checked out: `~/.tiny-coder/worktrees`. Created on first use.
pub struct WorktreesDir(pub PathBuf);

/// Projects, worktrees and threads. Keep critical sections short: copy out, then do slow work.
pub struct WorkspaceState(pub Mutex<WorkspaceStore>);

/// The local user profile.
pub struct ProfileState(pub Mutex<ProfileStore>);

impl ProfileState {
    pub fn lock(&self) -> AppResult<MutexGuard<'_, ProfileStore>> {
        self.0
            .lock()
            .map_err(|_| AppError::internal("profile state poisoned"))
    }
}

impl WorkspaceState {
    pub fn lock(&self) -> AppResult<MutexGuard<'_, WorkspaceStore>> {
        self.0
            .lock()
            .map_err(|_| AppError::internal("workspace state poisoned"))
    }

    pub fn project_root(&self, project_id: &str) -> AppResult<PathBuf> {
        self.lock()?.project_root(project_id)
    }
}
