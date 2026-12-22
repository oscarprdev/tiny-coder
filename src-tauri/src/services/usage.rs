//! The tokens every turn of the app used, per model, persisted as `usage.json` in the app
//! data dir. Kept apart from the threads, so deleting one does not change what was used.
//! Plain Rust, no Tauri types.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use crate::error::AppResult;
use crate::models::{ModelUsage, UsageStats};

pub struct UsageStore {
    file: PathBuf,
    stats: Mutex<UsageStats>,
}

impl UsageStore {
    /// Loads the counts from `file`, starting from nothing when it does not exist yet.
    pub fn load(file: PathBuf) -> AppResult<Self> {
        let stats = match fs::read_to_string(&file) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|e| {
                log::error!("usage file is corrupt, starting over: {e}");
                UsageStats::default()
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => UsageStats::default(),
            Err(e) => return Err(e.into()),
        };
        Ok(Self {
            file,
            stats: Mutex::new(stats),
        })
    }

    fn lock(&self) -> MutexGuard<'_, UsageStats> {
        // Nothing panics halfway through a change, so a poisoned lock still holds whole counts.
        self.stats.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn get(&self) -> UsageStats {
        self.lock().clone()
    }

    /// Adds what a turn that ended at `now` used.
    pub fn record(&self, turn: &[ModelUsage], now: i64) -> AppResult<()> {
        // The CLI's own notices look like responses of a model that used nothing.
        let turn: Vec<&ModelUsage> = turn.iter().filter(|m| m.tokens > 0).collect();
        if turn.is_empty() {
            return Ok(());
        }
        let mut stats = self.lock();
        if stats.models.is_empty() {
            stats.since = now;
        }
        stats.until = now;
        for used in turn {
            let known = stats
                .models
                .iter_mut()
                .find(|m| m.model == used.model && m.provider == used.provider);
            match known {
                Some(total) => total.tokens += used.tokens,
                None => stats.models.push(used.clone()),
            }
        }
        save(&self.file, &stats)
    }
}

/// Writes next to the file first, so a quit halfway never leaves half of it.
fn save(file: &Path, stats: &UsageStats) -> AppResult<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(stats)?)?;
    fs::rename(&tmp, file)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Provider;

    fn used(model: &str, tokens: u64) -> ModelUsage {
        ModelUsage {
            model: model.into(),
            provider: Provider::Claude,
            tokens,
        }
    }

    #[test]
    fn turns_add_up_per_model_and_survive_a_restart() {
        let dir = std::env::temp_dir().join(format!("tiny-coder-usage-{}", uuid::Uuid::new_v4()));
        let file = dir.join("usage.json");
        let store = UsageStore::load(file.clone()).expect("an empty store");
        store.record(&[used("<synthetic>", 0)], 1).expect("saved");
        store.record(&[used("opus", 10)], 2).expect("saved");
        store
            .record(&[used("opus", 5), used("haiku", 3)], 3)
            .expect("saved");

        let stats = UsageStore::load(file).expect("the saved store").get();
        assert_eq!((stats.since, stats.until), (2, 3));
        assert_eq!(stats.models, [used("opus", 15), used("haiku", 3)]);
        let _ = fs::remove_dir_all(dir);
    }
}
