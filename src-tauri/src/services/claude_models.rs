//! The models the local Claude Code offers: reads its answer, keeps the last good list on
//! disk and says what a model id supports. Plain Rust, no Tauri types.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::models::{ModelInfo, Provider};
use crate::services::claude::{is_known_effort, EFFORTS};

/// A Claude model as the CLI describes it, and as it is cached on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeModel {
    /// What `--model` takes: an alias (`opus`) or a full id for an older model.
    pub id: String,
    pub name: String,
    /// The effort levels it takes: `None` when the CLI did not say, empty when it takes none.
    pub efforts: Option<Vec<String>>,
    /// An older model the CLI lists apart from the current ones.
    pub overflow: bool,
}

/// Served until a list is synced, and always accepted: the CLI knows these aliases.
const FALLBACK: &[(&str, &str)] = &[("sonnet", "Sonnet"), ("opus", "Opus"), ("haiku", "Haiku")];

/// The CLI's entry that only repeats one of the others.
const DEFAULT_ENTRY: &str = "default";

const REFRESH_EVERY: Duration = Duration::from_secs(10 * 60);

/// Reads the CLI's answer to `initialize`. `None` for any other line, or a list with nothing in it.
pub fn parse_models(line: &str) -> Option<Vec<ClaudeModel>> {
    let value: Value = serde_json::from_str(line.trim()).ok()?;
    if value["type"] != "control_response" {
        return None;
    }
    let entries = value["response"]["response"]["models"].as_array()?;
    // An older CLI says nothing about effort: that is unknown, not "takes none".
    let knows_effort = entries.iter().any(|e| e["supportsEffort"] == true);
    let models: Vec<ClaudeModel> = entries
        .iter()
        .filter_map(|entry| {
            let id = entry["value"].as_str()?;
            if id.is_empty() || id == DEFAULT_ENTRY {
                return None;
            }
            let efforts = if !knows_effort {
                None
            } else if entry["supportsEffort"] != true {
                Some(Vec::new())
            } else {
                entry["supportedEffortLevels"].as_array().map(|levels| {
                    levels
                        .iter()
                        .filter_map(Value::as_str)
                        .filter(|level| is_known_effort(level))
                        .map(String::from)
                        .collect()
                })
            };
            Some(ClaudeModel {
                id: id.to_string(),
                name: entry["displayName"].as_str().unwrap_or(id).to_string(),
                efforts,
                overflow: entry["overflow"] == true,
            })
        })
        .collect();
    (!models.is_empty()).then_some(models)
}

/// Mirrors `effortFor` in `lib/models.ts`.
fn closest(taken: &[String], level: &str) -> Option<&'static str> {
    let rank = |level: &str| EFFORTS.iter().position(|known| *known == level);
    let chosen = rank(level)?;
    let ranks = taken.iter().filter_map(|l| rank(l));
    let lower = ranks.clone().filter(|r| *r < chosen).max();
    lower.or_else(|| ranks.min()).map(|r| EFFORTS[r])
}

fn fallback() -> Vec<ClaudeModel> {
    FALLBACK
        .iter()
        .map(|(id, name)| ClaudeModel {
            id: (*id).to_string(),
            name: (*name).to_string(),
            efforts: None,
            overflow: false,
        })
        .collect()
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

/// The synced list of Claude models, with a static fallback until there is one.
pub struct ModelCatalog {
    path: PathBuf,
    /// Empty until a list was read from disk or from the CLI.
    synced: RwLock<Vec<ClaudeModel>>,
    /// When the CLI was last asked. Held while asking, so only one refresh runs.
    attempted: Mutex<Option<Instant>>,
}

impl ModelCatalog {
    /// Starts from the list cached at `path`, if there is a readable one.
    pub fn load(path: PathBuf) -> Self {
        let synced = fs::read(&path)
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .unwrap_or_default();
        Self {
            path,
            synced: RwLock::new(synced),
            attempted: Mutex::new(None),
        }
    }

    fn current(&self) -> Vec<ClaudeModel> {
        // A poisoned lock still holds a whole list: it is only ever replaced at once.
        let synced = self.synced.read().unwrap_or_else(|e| e.into_inner());
        if synced.is_empty() {
            fallback()
        } else {
            synced.clone()
        }
    }

    fn find(&self, id: &str) -> Option<ClaudeModel> {
        self.current().into_iter().find(|m| m.id == id)
    }

    /// The folder the cache lives in.
    pub fn dir(&self) -> &Path {
        self.path.parent().unwrap_or(Path::new("/"))
    }

    pub fn list(&self) -> Vec<ModelInfo> {
        self.current()
            .into_iter()
            .map(|m| ModelInfo {
                id: m.id,
                name: m.name,
                provider: Provider::Claude,
                efforts: m.efforts,
                overflow: m.overflow,
            })
            .collect()
    }

    /// Whether a thread may run `id`: a listed model, a basic alias, or what the thread already had.
    pub fn accepts(&self, id: &str, saved: &[Option<&str>]) -> bool {
        self.find(id).is_some()
            || FALLBACK.iter().any(|(alias, _)| *alias == id)
            || saved.contains(&Some(id))
    }

    /// The name the picker shows; the id itself when it is unknown.
    pub fn name(&self, id: &str) -> String {
        self.find(id)
            .or_else(|| fallback().into_iter().find(|m| m.id == id))
            .map_or_else(|| id.to_string(), |m| m.name)
    }

    /// The `--effort` value for a turn: `level`, or the closest one below it that the model
    /// takes, else its lowest. `None` when it takes none. The thread keeps what was asked.
    pub fn effort<'a>(&self, id: &str, level: &'a str) -> Option<&'a str> {
        match self.find(id).and_then(|m| m.efforts) {
            Some(taken) if !taken.iter().any(|l| l == level) => closest(&taken, level),
            _ => Some(level),
        }
    }

    /// Replaces the list with what `fetch` returns, unless one ran recently or is running.
    /// A failed fetch keeps the current list.
    pub fn refresh(&self, fetch: impl FnOnce() -> Option<Vec<ClaudeModel>>) {
        let Ok(mut attempted) = self.attempted.try_lock() else {
            return;
        };
        if attempted.is_some_and(|at| at.elapsed() < REFRESH_EVERY) {
            return;
        }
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

    const RESPONSE: &str = r#"{"type":"control_response","response":{"subtype":"success","request_id":"1","response":{"models":[
        {"value":"default","resolvedModel":"claude-opus-5-6","displayName":"Default (recommended)","supportsEffort":true,"supportedEffortLevels":["low"]},
        {"value":"opus","resolvedModel":"claude-opus-5-6","displayName":"Opus 5.6","supportsEffort":true,"supportedEffortLevels":["low","medium","high","xhigh","max"]},
        {"value":"claude-opus-4-6","displayName":"Opus 4.6","overflow":true,"supportsEffort":true,"supportedEffortLevels":["low","high","turbo","max"]},
        {"value":"claude-haiku-4-5-20251001","displayName":"Haiku 4.5","overflow":true}
    ]}}}"#;

    fn cache() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tiny-coder-models-{}", uuid::Uuid::new_v4()));
        dir.join("models.json")
    }

    fn synced() -> ModelCatalog {
        let catalog = ModelCatalog::load(cache());
        catalog.refresh(|| parse_models(RESPONSE));
        catalog
    }

    fn ids(catalog: &ModelCatalog) -> Vec<String> {
        catalog.list().into_iter().map(|m| m.id).collect()
    }

    #[test]
    fn parses_the_models_without_the_default_entry() {
        let models = parse_models(RESPONSE).expect("a list");
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["opus", "claude-opus-4-6", "claude-haiku-4-5-20251001"]);
        assert_eq!(models[0].name, "Opus 5.6");
        assert!(!models[0].overflow);
        assert!(models[1].overflow);
    }

    #[test]
    fn parses_the_effort_levels_each_model_takes() {
        let models = parse_models(RESPONSE).expect("a list");
        // Levels the app does not know are left out.
        assert_eq!(
            models[1].efforts.as_deref(),
            Some(&["low".to_string(), "high".into(), "max".into()][..])
        );
        assert_eq!(models[2].efforts.as_deref(), Some(&[][..]));
    }

    #[test]
    fn effort_support_is_unknown_when_no_model_mentions_it() {
        let line = r#"{"type":"control_response","response":{"subtype":"success","response":{"models":[{"value":"opus","displayName":"Opus"}]}}}"#;
        assert_eq!(parse_models(line).expect("a list")[0].efforts, None);
    }

    #[test]
    fn other_lines_are_not_a_model_list() {
        for line in [
            "garbage",
            r#"{"type":"system","subtype":"hook_started"}"#,
            r#"{"type":"control_response","response":{"subtype":"error"}}"#,
            r#"{"type":"control_response","response":{"subtype":"success","response":{"models":[{"value":"default"}]}}}"#,
        ] {
            assert_eq!(parse_models(line), None, "{line}");
        }
    }

    #[test]
    fn serves_the_fallback_until_a_list_is_synced() {
        let catalog = ModelCatalog::load(cache());
        assert_eq!(ids(&catalog), ["sonnet", "opus", "haiku"]);
        assert!(catalog.list().iter().all(|m| m.efforts.is_none() && !m.overflow));
        assert_eq!(catalog.effort("sonnet", "xhigh"), Some("xhigh"));
    }

    #[test]
    fn a_synced_list_survives_a_restart() {
        let path = cache();
        ModelCatalog::load(path.clone()).refresh(|| parse_models(RESPONSE));
        let reloaded = ModelCatalog::load(path.clone());
        assert_eq!(ids(&reloaded), ["opus", "claude-opus-4-6", "claude-haiku-4-5-20251001"]);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_broken_cache_falls_back() {
        let path = cache();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "{not json").unwrap();
        assert_eq!(ids(&ModelCatalog::load(path.clone())), ["sonnet", "opus", "haiku"]);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn refreshes_are_throttled() {
        let catalog = synced();
        let mut asked = false;
        catalog.refresh(|| {
            asked = true;
            None
        });
        assert!(!asked);
    }

    #[test]
    fn a_failed_refresh_keeps_the_list() {
        let catalog = ModelCatalog::load(cache());
        catalog.refresh(|| None);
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
        let catalog = ModelCatalog::load(cache());
        catalog.refresh(|| {
            Some(vec![ClaudeModel {
                id: "opus".into(),
                name: "Opus".into(),
                efforts: Some(vec!["high".into(), "max".into()]),
                overflow: false,
            }])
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
