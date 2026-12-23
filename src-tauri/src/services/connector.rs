//! What connecting to a forge is, the same for GitHub and GitLab: `Connector` is the strategy, one
//! per forge. Plain Rust, no Tauri types.

use std::fs;
use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::error::AppResult;
use crate::models::Forge;
use crate::services::device_flow::DeviceFlowInfo;
use crate::services::github::Github;
use crate::services::gitlab::Gitlab;
use crate::services::provider::LoginOutcome;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectionState {
    Connected,
    /// The sign-in no longer works, or the CLI has none any more.
    Expired,
    Unreachable,
    Disconnected,
}

/// How a connection signs in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectionMethod {
    /// A pasted access token, kept in the Keychain.
    Token,
    /// The forge's CLI, asked for its token when needed.
    Cli,
    /// The browser sign-in, whose tokens are kept in the Keychain.
    Browser,
}

/// What the CLI is missing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CliNeeds {
    Install,
    Login,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionStatus {
    pub forge: Forge,
    pub state: ConnectionState,
    pub method: Option<ConnectionMethod>,
    pub needs: Option<CliNeeds>,
    /// The connected host, else the one last asked about.
    pub host: String,
    pub login: Option<String>,
    pub name: Option<String>,
    /// `None` when the sign-in doesn't say.
    pub can_write: Option<bool>,
    /// The day a token stops working, `YYYY-MM-DD`.
    pub expires_at: Option<String>,
    /// Why it is not connected.
    pub detail: Option<String>,
    /// Whether this build has an app ID to sign in with in the browser.
    pub browser: bool,
}

impl ConnectionStatus {
    pub fn new(forge: Forge, state: ConnectionState, host: &str, browser: bool) -> Self {
        Self {
            forge,
            state,
            method: None,
            needs: None,
            host: host.to_string(),
            login: None,
            name: None,
            can_write: None,
            expires_at: None,
            detail: None,
            browser,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignInResult {
    pub outcome: LoginOutcome,
    /// Set when `outcome` is `connected`.
    pub status: Option<ConnectionStatus>,
}

impl SignInResult {
    pub fn without_connection(outcome: LoginOutcome) -> Self {
        Self {
            outcome,
            status: None,
        }
    }
}

/// One forge's connection. Every call may block on the network, a CLI or the Keychain. A forge
/// with a single host ignores `host`.
pub trait Connector: Send + Sync {
    /// Asks the forge who the sign-in in use belongs to.
    fn status(&self) -> ConnectionStatus;
    fn connect_token(&self, host: &str, token: &str) -> AppResult<ConnectionStatus>;
    /// When the CLI isn't ready the answer says what it needs.
    fn connect_cli(&self, host: &str) -> AppResult<ConnectionStatus>;
    fn start_sign_in(&self, host: &str) -> AppResult<DeviceFlowInfo>;
    /// Blocks until the browser sign-in ends, and saves it when it went through.
    fn wait_sign_in(&self) -> AppResult<SignInResult>;
    fn cancel_sign_in(&self);
    /// The page where the sign-in's code is typed.
    fn verification_uri(&self) -> AppResult<String>;
    /// The page where an access token is made.
    fn token_page(&self, host: &str) -> AppResult<String>;
    /// Forgets the connection and the tokens the app keeps. A CLI stays signed in.
    fn disconnect(&self) -> AppResult<ConnectionStatus>;
}

/// Managed state holding the injected connectors.
pub struct Connectors {
    pub github: Arc<Github>,
    pub gitlab: Arc<Gitlab>,
}

impl Connectors {
    pub fn of(&self, forge: Forge) -> Arc<dyn Connector> {
        match forge {
            Forge::Github => self.github.clone(),
            Forge::Gitlab => self.gitlab.clone(),
        }
    }
}

/// Replaces `file` with `value`, never leaving half of it.
pub fn write_json(file: &Path, value: &impl Serialize) -> AppResult<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(value)?)?;
    fs::rename(&tmp, file)?;
    Ok(())
}
