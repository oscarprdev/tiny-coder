//! The models a provider's CLI offers: keeps the last good list on disk and says what a model id
//! supports. Outside, ids have their provider's prefix; in here and on disk they are the CLI's own.
//! Plain Rust, no Tauri types.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::models::{ModelInfo, Provider};

/// The effort levels of the app, lowest first.
pub(crate) const EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max", "ultra"];

const REFRESH_EVERY: Duration = Duration::from_secs(10 * 60);

/// A model as its CLI describes it, and as it is cached on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogModel {
    /// What the CLI's `--model` takes.
    pub id: String,
    pub name: String,
    /// The CLI's own words about it. `None` when it says nothing, and in older caches.
    #[serde(default)]
    pub description: Option<String>,
    /// The effort levels it takes: `None` when the CLI did not say, empty when it takes none.
    pub efforts: Option<Vec<String>>,
    /// An older model, listed apart from the current ones.
    pub overflow: bool,
}

pub fn is_known_effort(level: &str) -> bool {
    EFFORTS.contains(&level)
}

/// A model's description as its CLI gave it. `None` for a missing or blank one.
pub(crate) fn description_of(value: &Value) -> Option<String> {
    let text = value.as_str()?.trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// Mirrors `effortFor` in `lib/models.ts`.
fn closest(taken: &[String], level: &str) -> Option<&'static str> {
    let rank = |level: &str| EFFORTS.iter().position(|known| *known == level);
    let chosen = rank(level)?;
    let ranks = taken.iter().filter_map(|l| rank(l));
    let lower = ranks.clone().filter(|r| *r < chosen).max();
    lower.or_else(|| ranks.min()).map(|r| EFFORTS[r])
}

/// Writes next to the cache first, so a quit halfway never leaves half a list.
pub(crate) fn save<T: Serialize>(path: &Path, list: &[T]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(list)?)?;
    fs::rename(&tmp, path)
}

/// The synced list of a provider's models, with a static fallback until there is one.
pub struct ModelCatalog {
    provider: Provider,
    path: PathBuf,
    /// Served until a list is synced, and always accepted: the CLI knows these.
    fallback: Vec<CatalogModel>,
    /// Empty until a list was read from disk or from the CLI.
    synced: RwLock<Vec<CatalogModel>>,
    /// When the CLI was last asked. Held while asking, so only one refresh runs.
    attempted: Mutex<Option<Instant>>,
}

impl ModelCatalog {
    /// Starts from the list cached at `path`, if there is a readable one.
    pub fn load(provider: Provider, path: PathBuf, fallback: Vec<CatalogModel>) -> Self {
        let synced = fs::read(&path)
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .unwrap_or_default();
        Self {
            provider,
            path,
            fallback,
            synced: RwLock::new(synced),
            attempted: Mutex::new(None),
        }
    }

    fn current(&self) -> Vec<CatalogModel> {
        // A poisoned lock still holds a whole list: it is only ever replaced at once.
        let synced = self.synced.read().unwrap_or_else(|e| e.into_inner());
        if synced.is_empty() {
            self.fallback.clone()
        } else {
            synced.clone()
        }
    }

    /// What the CLI calls the model `id`.
    pub fn cli_id<'a>(&self, id: &'a str) -> &'a str {
        id.strip_prefix(self.provider.prefix()).unwrap_or(id)
    }

    fn find(&self, id: &str) -> Option<CatalogModel> {
        let id = id.strip_prefix(self.provider.prefix())?;
        self.current().into_iter().find(|m| m.id == id)
    }

    fn find_fallback(&self, id: &str) -> Option<&CatalogModel> {
        let id = id.strip_prefix(self.provider.prefix())?;
        self.fallback.iter().find(|m| m.id == id)
    }

    /// The folder the cache lives in.
    pub fn dir(&self) -> &Path {
        self.path.parent().unwrap_or(Path::new("/"))
    }

    pub fn list(&self) -> Vec<ModelInfo> {
        self.current()
            .into_iter()
            .map(|m| ModelInfo {
                id: format!("{}{}", self.provider.prefix(), m.id),
                name: m.name,
                description: m.description,
                provider: self.provider,
                efforts: m.efforts,
                overflow: m.overflow,
            })
            .collect()
    }

    /// Whether a thread may run `id`: a listed model, a fallback one, or what the thread already had.
    pub fn accepts(&self, id: &str, saved: &[Option<&str>]) -> bool {
        self.find(id).is_some() || self.find_fallback(id).is_some() || saved.contains(&Some(id))
    }

    /// The name the picker shows; the id itself when it is unknown.
    pub fn name(&self, id: &str) -> String {
        self.find(id)
            .or_else(|| self.find_fallback(id).cloned())
            .map_or_else(|| id.to_string(), |m| m.name)
    }

    /// The effort a turn runs with: `level`, or the closest one below it that the model takes, else
    /// its lowest. `None` when it takes none. The thread keeps what was asked.
    pub fn effort<'a>(&self, id: &str, level: &'a str) -> Option<&'a str> {
        match self.find(id).and_then(|m| m.efforts) {
            Some(taken) if !taken.iter().any(|l| l == level) => closest(&taken, level),
            // Few models take this one, so it needs a list that says so.
            None if level == "ultra" => Some("max"),
            _ => Some(level),
        }
    }

    /// Replaces the list with what `fetch` returns, unless one ran recently or is running. `now`
    /// asks all the same, after the one running: what it is told may be old already. A failed
    /// fetch keeps the current list.
    pub fn refresh(&self, now: bool, fetch: impl FnOnce() -> Option<Vec<CatalogModel>>) {
        let mut attempted = if now {
            self.attempted.lock().unwrap_or_else(|e| e.into_inner())
        } else {
            let Ok(attempted) = self.attempted.try_lock() else {
                return;
            };
            if attempted.is_some_and(|at| at.elapsed() < REFRESH_EVERY) {
                return;
            }
            attempted
        };
        *attempted = Some(Instant::now());
        let Some(models) = fetch().filter(|m| !m.is_empty()) else {
            return;
        };
        let mut synced = self.synced.write().unwrap_or_else(|e| e.into_inner());
        if *synced == models {
            return;
        }
        if let Err(e) = save(&self.path, &models) {
            log::warn!("could not cache the model list: {e}");
        }
        *synced = models;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(id: &str, name: &str, efforts: Option<&[&str]>, overflow: bool) -> CatalogModel {
        CatalogModel {
            id: id.into(),
            name: name.into(),
            description: None,
            efforts: efforts.map(|levels| levels.iter().map(|l| (*l).to_string()).collect()),
            overflow,
        }
    }

    fn cache() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tiny-coder-models-{}", uuid::Uuid::new_v4()));
        dir.join("models.json")
    }

    fn load(path: PathBuf) -> ModelCatalog {
        let fallback = [("sonnet", "Sonnet"), ("opus", "Opus"), ("haiku", "Haiku")]
            .map(|(id, name)| model(id, name, None, false));
        ModelCatalog::load(Provider::Claude, path, fallback.to_vec())
    }

    fn answer() -> Option<Vec<CatalogModel>> {
        Some(vec![
            model("opus", "Opus 5.6", Some(EFFORTS), false),
            model(
                "claude-opus-4-6",
                "Opus 4.6",
                Some(&["low", "high", "max"]),
                true,
            ),
            model("claude-haiku-4-5-20251001", "Haiku 4.5", Some(&[]), true),
        ])
    }

    fn synced() -> ModelCatalog {
        let catalog = load(cache());
        catalog.refresh(false, answer);
        catalog
    }

    fn ids(catalog: &ModelCatalog) -> Vec<String> {
        catalog.list().into_iter().map(|m| m.id).collect()
    }

    #[test]
    fn serves_the_fallback_until_a_list_is_synced() {
        let catalog = load(cache());
        assert_eq!(ids(&catalog), ["sonnet", "opus", "haiku"]);
        assert!(catalog
            .list()
            .iter()
            .all(|m| m.efforts.is_none() && !m.overflow));
        assert_eq!(catalog.effort("sonnet", "xhigh"), Some("xhigh"));
    }

    #[test]
    fn a_synced_list_survives_a_restart() {
        let path = cache();
        load(path.clone()).refresh(false, answer);
        let reloaded = load(path.clone());
        assert_eq!(
            ids(&reloaded),
            ["opus", "claude-opus-4-6", "claude-haiku-4-5-20251001"]
        );
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_broken_cache_falls_back() {
        let path = cache();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "{not json").unwrap();
        assert_eq!(ids(&load(path.clone())), ["sonnet", "opus", "haiku"]);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_cache_without_descriptions_still_loads() {
        let path = cache();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let old = r#"[{"id":"opus","name":"Opus","efforts":null,"overflow":false}]"#;
        std::fs::write(&path, old).unwrap();
        let models = load(path.clone()).list();
        assert_eq!(models[0].id, "opus");
        assert_eq!(models[0].description, None);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn refreshes_are_throttled() {
        let catalog = synced();
        let mut asked = false;
        catalog.refresh(false, || {
            asked = true;
            None
        });
        assert!(!asked);
    }

    #[test]
    fn a_failed_refresh_keeps_the_list() {
        let catalog = load(cache());
        catalog.refresh(false, || None);
        assert_eq!(ids(&catalog), ["sonnet", "opus", "haiku"]);
    }

    #[test]
    fn accepts_listed_basic_and_already_saved_models() {
        let catalog = synced();
        assert!(catalog.accepts("claude-opus-4-6", &[]));
        // An alias threads were saved with before the list was synced.
        assert!(catalog.accepts("sonnet", &[]));
        assert!(catalog.accepts("claude-opus-4-1", &[None, Some("claude-opus-4-1")]));
        assert!(!catalog.accepts("claude-opus-4-1", &[None, Some("opus")]));
        assert!(!catalog.accepts("default", &[]));
    }

    #[test]
    fn names_come_from_the_synced_list() {
        let catalog = synced();
        assert_eq!(catalog.name("opus"), "Opus 5.6");
        assert_eq!(catalog.name("sonnet"), "Sonnet");
        assert_eq!(catalog.name("claude-gone"), "claude-gone");
    }

    #[test]
    fn effort_is_lowered_to_the_closest_level_the_model_takes() {
        let catalog = synced();
        assert_eq!(catalog.effort("opus", "xhigh"), Some("xhigh"));
        // Takes low, high and max.
        assert_eq!(catalog.effort("claude-opus-4-6", "xhigh"), Some("high"));
        assert_eq!(catalog.effort("claude-opus-4-6", "medium"), Some("low"));
    }

    #[test]
    fn effort_below_every_level_takes_the_lowest_one() {
        let catalog = load(cache());
        catalog.refresh(false, || {
            Some(vec![model("opus", "Opus", Some(&["high", "max"]), false)])
        });
        assert_eq!(catalog.effort("opus", "low"), Some("high"));
    }

    #[test]
    fn effort_is_left_out_only_when_the_model_takes_none() {
        let catalog = synced();
        assert_eq!(catalog.effort("claude-haiku-4-5-20251001", "high"), None);
        // Nothing is known about an unlisted model, so it gets what was asked.
        assert_eq!(catalog.effort("claude-gone", "high"), Some("high"));
    }
}
