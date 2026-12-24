//! The agents' command line tools. `ProviderCli` is the strategy interface, one struct per tool.
//! `Providers` holds them all, each with its models and its one sign-in at a time. Plain Rust, no
//! Tauri types.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::{mem, thread};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::models::{ModelInfo, ModelUsage, PlanUsage, Provider, ProviderStatus, TurnEvent};
use crate::services::model_catalog::{CatalogModel, ModelCatalog};
use crate::services::process::{Pause, RunError};

/// A provider's command line tool: whether it can be used, how the user signs in, which models it
/// offers and how it runs a turn. Every method may start a process, so all of them block.
pub trait ProviderCli: Send + Sync {
    /// Whether it is installed and signed in, and as whom.
    fn status(&self) -> ProviderStatus;

    /// Signs in through the browser and waits for it to end. Setting `cancel` stops waiting. A tool
    /// that can only sign in from a terminal refuses with the command to run.
    fn login(&self, cancel: &AtomicBool) -> AppResult<LoginOutcome>;

    fn logout(&self) -> AppResult<()>;

    /// The models it offers, asked in `dir` without sending a prompt. `None` when it can't say.
    fn models(&self, dir: &Path) -> Option<Vec<CatalogModel>>;

    /// The subscription's limits, asked in `dir` without sending a prompt. `None` when it can't say.
    fn plan_usage(&self, _dir: &Path) -> Option<PlanUsage> {
        None
    }

    /// Runs one prompt in `cwd` and returns the final answer, reporting what the agent does to
    /// `on_event` as it happens.
    fn run_turn(
        &self,
        cwd: &Path,
        config: TurnConfig<'_>,
        prompt: &str,
        on_event: &mut dyn FnMut(TurnEvent),
    ) -> TurnEnd;
}

/// What the agent may do on a turn. Codex runs commands at every level, in a sandbox that keeps
/// them within it. Cursor runs none below Full access.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Permission {
    /// Plans and reads, edits nothing.
    ReadOnly,
    /// Edits files, no shell.
    #[default]
    Edit,
    /// Edits files and runs a short list of read-only shell commands.
    EditShell,
    /// Everything, no prompts.
    Full,
}

/// An agent's conversation, to go on with it next turn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Session {
    pub id: String,
    /// The tokens used in it so far, for a CLI that only says the running total.
    pub tokens: Option<u64>,
}

impl From<String> for Session {
    fn from(id: String) -> Self {
        Session { id, tokens: None }
    }
}

/// An MCP server as a CLI is given it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpTarget {
    /// Letters, digits and `_`: the CLIs put it in the names of its tools.
    pub name: String,
    pub url: String,
    /// The shell command that prints the headers with its key, for a server that has one. The CLI
    /// runs it, so the key is in no argument, file or environment that the agent could read.
    pub headers: Option<String>,
}

/// How one turn runs, besides the prompt.
#[derive(Debug, Clone, Copy)]
pub struct TurnConfig<'a> {
    /// What the CLI calls the model.
    pub model: &'a str,
    /// Reasoning effort, `None` to leave the CLI's own.
    pub effort: Option<&'a str>,
    pub permission: Permission,
    /// Folders outside the working one the agent may read.
    pub extra_dirs: &'a [PathBuf],
    /// The MCP servers the agent may use, besides those of the user's own config.
    pub mcp: &'a [McpTarget],
    /// The conversation to resume.
    pub session: Option<&'a Session>,
    /// Set by the user to stop the turn: the process is killed.
    pub cancel: &'a AtomicBool,
    /// Set by the user to pause the turn: the process stands still.
    pub pause: &'a Pause,
}

/// How one turn ended.
#[derive(Debug, PartialEq, Eq)]
pub struct TurnEnd {
    /// The answer, or why there is none.
    pub answer: Result<String, TurnError>,
    /// The conversation to resume next turn, when the agent got as far as opening one.
    pub session: Option<Session>,
    /// The tokens it used, per model. A stopped or failed turn used some too.
    pub usage: Vec<ModelUsage>,
    /// Something the thread has to say about the turn besides the answer.
    pub note: Option<&'static str>,
}

impl TurnEnd {
    pub fn failed(error: TurnError) -> Self {
        TurnEnd {
            answer: Err(error),
            session: None,
            usage: Vec::new(),
            note: None,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum TurnError {
    NotInstalled,
    TimedOut,
    /// The user stopped the turn.
    Cancelled,
    /// The CLI ran but failed; the text is its own message.
    Failed(String),
}

impl From<RunError> for TurnError {
    fn from(e: RunError) -> Self {
        match e {
            RunError::Spawn(e) if e.kind() == std::io::ErrorKind::NotFound => {
                TurnError::NotInstalled
            }
            RunError::Spawn(e) => TurnError::Failed(e.to_string()),
            RunError::TimedOut => TurnError::TimedOut,
            RunError::Cancelled => TurnError::Cancelled,
        }
    }
}

/// How a browser sign-in ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LoginOutcome {
    Connected,
    Denied,
    Expired,
    Cancelled,
}

/// One browser sign-in at a time. Starting another, cancelling or ending stops one still waiting.
#[derive(Default)]
pub struct SignIn {
    /// Tells the last one started to stop.
    cancel: Mutex<Arc<AtomicBool>>,
    /// Held by the one running until its process is gone.
    running: Mutex<()>,
}

impl SignIn {
    pub fn run(
        &self,
        login: impl FnOnce(&AtomicBool) -> AppResult<LoginOutcome>,
    ) -> AppResult<LoginOutcome> {
        let cancel = Arc::new(AtomicBool::new(false));
        let old = mem::replace(&mut *lock(&self.cancel), cancel.clone());
        old.store(true, Ordering::SeqCst);
        // The old one may still be listening where the browser comes back to.
        let _running = lock(&self.running);
        if cancel.load(Ordering::SeqCst) {
            return Ok(LoginOutcome::Cancelled);
        }
        login(&cancel)
    }

    pub fn cancel(&self) {
        lock(&self.cancel).store(true, Ordering::SeqCst);
    }

    /// Cancels and waits until its process is gone. No other one starts meanwhile.
    fn end(&self) {
        let cancel = lock(&self.cancel);
        cancel.store(true, Ordering::SeqCst);
        drop(lock(&self.running));
    }
}

/// Neither lock guards anything a panic could leave half done, so a poisoned one is still usable.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// A provider's CLI and what the app keeps about it. Signing in and out goes through here.
pub struct ProviderEntry {
    pub cli: Arc<dyn ProviderCli>,
    pub catalog: ModelCatalog,
    sign_in: SignIn,
}

impl ProviderEntry {
    pub fn new(cli: Arc<dyn ProviderCli>, catalog: ModelCatalog) -> Self {
        Self {
            cli,
            catalog,
            sign_in: SignIn::default(),
        }
    }

    /// Signs in through the browser and blocks until it ends, ending one still waiting first.
    pub fn login(&self) -> AppResult<LoginOutcome> {
        self.sign_in.run(|cancel| self.cli.login(cancel))
    }

    /// Stops a sign-in that is still waiting, which then answers `Cancelled`.
    pub fn cancel_login(&self) {
        self.sign_in.cancel();
    }

    /// Signs out. A sign-in still waiting ends first: finishing it in the browser later would sign
    /// in again.
    pub fn logout(&self) -> AppResult<()> {
        self.sign_in.end();
        self.cli.logout()
    }

    fn refresh_models(&self, now: bool) {
        let dir = self.catalog.dir();
        self.catalog.refresh(now, || self.cli.models(dir));
    }
}

/// Every provider of the app. A field each, so a new `Provider` does not compile without its own.
pub struct Providers {
    pub claude: ProviderEntry,
    pub openai: ProviderEntry,
    pub cursor: ProviderEntry,
}

impl Providers {
    pub fn of(&self, provider: Provider) -> &ProviderEntry {
        match provider {
            Provider::Claude => &self.claude,
            Provider::OpenAi => &self.openai,
            Provider::Cursor => &self.cursor,
        }
    }

    /// In the order the app shows them.
    fn all(&self) -> [&ProviderEntry; 3] {
        let Self {
            claude,
            openai,
            cursor,
        } = self;
        [claude, openai, cursor]
    }

    /// The models known now: each provider's synced or cached list, or a static one before that.
    pub fn models(&self) -> Vec<ModelInfo> {
        self.all()
            .into_iter()
            .flat_map(|provider| provider.catalog.list())
            .collect()
    }

    /// Asks one provider for its models right now, or all of those that are due, at the same time.
    pub fn refresh_models(&self, only: Option<Provider>) {
        if let Some(provider) = only {
            return self.of(provider).refresh_models(true);
        }
        thread::scope(|scope| {
            for provider in self.all() {
                scope.spawn(|| provider.refresh_models(false));
            }
        });
    }

    /// Ends every sign-in still waiting and returns once their processes are gone: when the app
    /// quits, since nothing else would end them.
    pub fn end_logins(&self) {
        thread::scope(|scope| {
            for provider in self.all() {
                scope.spawn(|| provider.sign_in.end());
            }
        });
    }

    /// The provider that runs `model`, which must be listed or one of `saved`, those the thread
    /// already has: a model that left the list does not lock its threads.
    pub fn check_model(&self, model: &str, saved: &[Option<&str>]) -> AppResult<Provider> {
        Provider::of_model(model)
            .filter(|provider| self.of(*provider).catalog.accepts(model, saved))
            .ok_or_else(|| AppError::InvalidInput("Unknown model".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn permission_serializes_camel_case() {
        assert_eq!(
            serde_json::to_string(&Permission::EditShell).unwrap(),
            "\"editShell\""
        );
        assert_eq!(
            serde_json::from_str::<Permission>("\"readOnly\"").unwrap(),
            Permission::ReadOnly
        );
    }

    #[test]
    fn a_new_login_stops_the_one_still_waiting() {
        let sign_in = SignIn::default();
        let (waits, waiting) = mpsc::channel();
        thread::scope(|scope| {
            let first = scope.spawn(|| {
                sign_in.run(|cancel| {
                    waits.send(()).unwrap();
                    while !cancel.load(Ordering::SeqCst) {
                        thread::sleep(Duration::from_millis(5));
                    }
                    Ok(LoginOutcome::Cancelled)
                })
            });
            waiting.recv().unwrap();
            let second = sign_in.run(|_| Ok(LoginOutcome::Connected));
            assert_eq!(second.unwrap(), LoginOutcome::Connected);
            assert_eq!(first.join().unwrap().unwrap(), LoginOutcome::Cancelled);
        });
    }
}
