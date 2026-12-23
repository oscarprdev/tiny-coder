//! The tokens every turn of the app used, per model, persisted as `usage.json` in the app
//! data dir. Kept apart from the threads, so deleting one does not change what was used.
//! Plain Rust, no Tauri types.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::AppResult;
use crate::models::{ModelUsage, Provider, UsageStats};

/// The counts as they are saved. Entries this build can't read, such as those of a provider it
/// doesn't have, are kept and written back where they were. Builds that know only Claude and Grok
/// ignore `newer`, so the counts of every other provider go there.
#[derive(Default, Serialize, Deserialize)]
struct Saved {
    #[serde(default)]
    since: i64,
    #[serde(default)]
    until: i64,
    #[serde(default)]
    models: Vec<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    newer: Vec<Value>,
}

/// The counts in memory: those of the providers this build has, and the rest as they were read.
#[derive(Default)]
struct Counts {
    stats: UsageStats,
    models: Vec<Value>,
    newer: Vec<Value>,
}

impl From<Saved> for Counts {
    fn from(saved: Saved) -> Self {
        let mut known = Vec::new();
        let mut keep_unknown = |entries: Vec<Value>| {
            let mut unknown = Vec::new();
            for entry in entries {
                match ModelUsage::deserialize(&entry) {
                    Ok(used) => known.push(used),
                    Err(_) => unknown.push(entry),
                }
            }
            unknown
        };
        let (models, newer) = (keep_unknown(saved.models), keep_unknown(saved.newer));
        Counts {
            stats: UsageStats {
                since: saved.since,
                until: saved.until,
                models: known,
            },
            models,
            newer,
        }
    }
}

pub struct UsageStore {
    file: PathBuf,
    counts: Mutex<Counts>,
}

impl UsageStore {
    /// Loads the counts from `file`, starting from nothing when it does not exist yet.
    pub fn load(file: PathBuf) -> AppResult<Self> {
        let saved = match fs::read_to_string(&file) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|e| {
                log::error!("usage file is corrupt, starting over: {e}");
                Saved::default()
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Saved::default(),
            Err(e) => return Err(e.into()),
        };
        Ok(Self {
            file,
            counts: Mutex::new(saved.into()),
        })
    }

    fn lock(&self) -> MutexGuard<'_, Counts> {
        // Nothing panics halfway through a change, so a poisoned lock still holds whole counts.
        self.counts.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn get(&self) -> UsageStats {
        self.lock().stats.clone()
    }

    /// Adds what a turn that ended at `now` used.
    pub fn record(&self, turn: &[ModelUsage], now: i64) -> AppResult<()> {
        // The CLI's own notices look like responses of a model that used nothing.
        let turn: Vec<&ModelUsage> = turn.iter().filter(|m| m.tokens > 0).collect();
        if turn.is_empty() {
            return Ok(());
        }
        let mut counts = self.lock();
        if counts.stats.models.is_empty() && counts.models.is_empty() && counts.newer.is_empty() {
            counts.stats.since = now;
        }
        counts.stats.until = now;
        for used in turn {
            let known = counts
                .stats
                .models
                .iter_mut()
                .find(|m| m.model == used.model && m.provider == used.provider);
            match known {
                Some(total) => total.tokens += used.tokens,
                None => counts.stats.models.push(used.clone()),
            }
        }
        save(&self.file, &counts)
    }
}

/// Writes next to the file first, so a quit halfway never leaves half of it.
fn save(file: &Path, counts: &Counts) -> AppResult<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let mut saved = Saved {
        since: counts.stats.since,
        until: counts.stats.until,
        ..Saved::default()
    };
    for used in &counts.stats.models {
        let list = match used.provider {
            Provider::Claude => &mut saved.models,
            Provider::OpenAi | Provider::Cursor => &mut saved.newer,
        };
        list.push(serde_json::to_value(used)?);
    }
    saved.models.extend(counts.models.iter().cloned());
    saved.newer.extend(counts.newer.iter().cloned());
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(&saved)?)?;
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

    #[test]
    fn counts_of_a_provider_it_does_not_have_are_kept() {
        // Grok's were saved by the app itself, the second one is of a later build.
        let dir = std::env::temp_dir().join(format!("tiny-coder-usage-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("temp dir");
        let file = dir.join("usage.json");
        let raw = r#"{"since":5,"until":6,
            "models":[{"model":"grok-4.6","provider":"grok","tokens":7}],
            "newer":[{"model":"gone-2","provider":"later","tokens":9,"extra":true}]}"#;
        fs::write(&file, raw).expect("written");
        let store = UsageStore::load(file.clone()).expect("the store");
        assert!(store.get().models.is_empty());
        store.record(&[used("opus", 10)], 8).expect("saved");

        let saved: Value =
            serde_json::from_slice(&fs::read(&file).expect("the file")).expect("json");
        assert_eq!((&saved["since"], &saved["until"]), (&5.into(), &8.into()));
        assert_eq!(saved["models"][0]["model"], "opus");
        assert_eq!(saved["models"][1]["tokens"], 7);
        assert_eq!(saved["newer"][0]["extra"], true);
        let _ = fs::remove_dir_all(dir);
    }
}
