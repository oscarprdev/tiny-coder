//! The skills a provider's CLI ships with, which have no file in the folder or the home
//! folder. `BuiltinSkillSource` is the strategy interface: each CLI implements how it reports
//! them, and `BuiltinSkillCatalog` keeps the last answer. Plain Rust, no Tauri types.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::models::Provider;
use crate::services::model_catalog::save;

const REFRESH_EVERY: Duration = Duration::from_secs(10 * 60);

/// A skill as the CLI describes it, and as it is cached on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinSkill {
    pub name: String,
    /// The CLI's whole description, which is all there is to preview: it has no file.
    pub description: String,
}

/// How one provider's CLI says which skills it ships with.
pub trait BuiltinSkillSource: Send + Sync {
    /// Asks in `cwd` without sending a prompt. `None` when the CLI can't say.
    fn fetch(&self, cwd: &Path) -> Option<Vec<BuiltinSkill>>;
}

/// One provider's built-in skills: the last answer of its CLI, cached on disk.
pub struct BuiltinSkillCatalog {
    source: Arc<dyn BuiltinSkillSource>,
    path: PathBuf,
    synced: RwLock<Vec<BuiltinSkill>>,
    /// When the CLI was last asked. Held while asking, so only one refresh runs.
    attempted: Mutex<Option<Instant>>,
}

impl BuiltinSkillCatalog {
    /// Starts from the list cached at `path`, if there is a readable one.
    pub fn load(source: Arc<dyn BuiltinSkillSource>, path: PathBuf) -> Self {
        let synced = fs::read(&path)
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .unwrap_or_default();
        Self {
            source,
            path,
            synced: RwLock::new(synced),
            attempted: Mutex::new(None),
        }
    }

    /// The skills known now. Never asks the CLI.
    pub fn list(&self) -> Vec<BuiltinSkill> {
        // A poisoned lock still holds a whole list: it is only ever replaced at once.
        self.synced.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Asks the CLI again unless it was asked recently, waiting for a refresh already running
    /// so its caller gets that answer. A failed one keeps the current list. Blocking.
    pub fn refresh(&self) {
        let mut attempted = self.attempted.lock().unwrap_or_else(|e| e.into_inner());
        if attempted.is_some_and(|at| at.elapsed() < REFRESH_EVERY) {
            return;
        }
        let cwd = self.path.parent().unwrap_or(Path::new("/"));
        let fetched = self.source.fetch(cwd);
        *attempted = Some(Instant::now());
        let Some(skills) = fetched else {
            return;
        };
        let mut synced = self.synced.write().unwrap_or_else(|e| e.into_inner());
        if *synced == skills {
            return;
        }
        if let Err(e) = save(&self.path, &skills) {
            log::warn!("could not cache the built-in skills: {e}");
        }
        *synced = skills;
    }
}

/// Every provider's catalog, picked by the thread's model.
pub struct BuiltinSkills {
    claude: BuiltinSkillCatalog,
    openai: BuiltinSkillCatalog,
    grok: BuiltinSkillCatalog,
}

impl BuiltinSkills {
    pub fn new(
        claude: BuiltinSkillCatalog,
        openai: BuiltinSkillCatalog,
        grok: BuiltinSkillCatalog,
    ) -> Self {
        Self {
            claude,
            openai,
            grok,
        }
    }

    pub fn of(&self, provider: Provider) -> &BuiltinSkillCatalog {
        match provider {
            Provider::Claude => &self.claude,
            Provider::OpenAi => &self.openai,
            Provider::Grok => &self.grok,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Fake {
        answer: Option<Vec<BuiltinSkill>>,
        asked: AtomicUsize,
    }

    impl BuiltinSkillSource for Fake {
        fn fetch(&self, _cwd: &Path) -> Option<Vec<BuiltinSkill>> {
            self.asked.fetch_add(1, Ordering::SeqCst);
            self.answer.clone()
        }
    }

    fn fake(names: Option<&[&str]>) -> Arc<Fake> {
        let skill = |name: &&str| BuiltinSkill {
            name: (*name).to_string(),
            description: String::new(),
        };
        Arc::new(Fake {
            answer: names.map(|n| n.iter().map(skill).collect()),
            asked: AtomicUsize::new(0),
        })
    }

    fn cache() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tiny-coder-builtins-{}", uuid::Uuid::new_v4()));
        dir.join("skills.json")
    }

    fn names(catalog: &BuiltinSkillCatalog) -> Vec<String> {
        catalog.list().into_iter().map(|s| s.name).collect()
    }

    #[test]
    fn lists_nothing_until_the_cli_was_asked() {
        let source = fake(Some(&["verify"]));
        let catalog = BuiltinSkillCatalog::load(source.clone(), cache());
        assert!(catalog.list().is_empty());
        assert_eq!(source.asked.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn keeps_the_answer_and_asks_again_only_after_a_while() {
        let source = fake(Some(&["verify"]));
        let path = cache();
        let catalog = BuiltinSkillCatalog::load(source.clone(), path.clone());
        catalog.refresh();
        catalog.refresh();
        assert_eq!(names(&catalog), ["verify"]);
        assert_eq!(source.asked.load(Ordering::SeqCst), 1);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn the_list_survives_a_restart_and_a_failed_refresh() {
        let path = cache();
        BuiltinSkillCatalog::load(fake(Some(&["verify"])), path.clone()).refresh();
        let reloaded = BuiltinSkillCatalog::load(fake(None), path.clone());
        assert_eq!(names(&reloaded), ["verify"]);
        reloaded.refresh();
        assert_eq!(names(&reloaded), ["verify"]);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn each_provider_has_its_own_source() {
        let skills = BuiltinSkills::new(
            BuiltinSkillCatalog::load(fake(Some(&["verify"])), cache()),
            BuiltinSkillCatalog::load(Arc::new(crate::services::codex::CodexCli), cache()),
            BuiltinSkillCatalog::load(Arc::new(crate::services::grok::GrokCli), cache()),
        );
        skills.of(Provider::Claude).refresh();
        skills.of(Provider::Grok).refresh();
        assert_eq!(names(skills.of(Provider::Claude)), ["verify"]);
        // Grok has no way to report its own, so the group stays hidden.
        assert!(skills.of(Provider::Grok).list().is_empty());
    }
}
