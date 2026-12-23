//! The connection to github.com: a pasted or browser token kept in the Keychain, or the one of the
//! user's `gh`, only kept in memory. `github.json` says who and how, never the token. Plain Rust,
//! no Tauri types.

use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::models::Forge;
use crate::services::connector::{
    write_json, CliNeeds, ConnectionMethod, ConnectionState, ConnectionStatus, Connector,
    SignInResult,
};
use crate::services::device_flow::{self, DeviceFlow, DeviceFlowInfo, Endpoints, Outcome};
use crate::services::github_api;
use crate::services::github_cli::{self, GithubCli};
use crate::services::provider::LoginOutcome;
use crate::services::secrets::{check_key, Secrets};

const HOST: &str = "github.com";
const USER_URL: &str = "https://api.github.com/user";
/// `repo` is what changing pull requests and rerunning checks takes.
const TOKEN_PAGE: &str =
    "https://github.com/settings/tokens/new?scopes=repo,read:user&description=Tiny+Coder";
static ENDPOINTS: Endpoints = Endpoints {
    name: "GitHub",
    device_url: "https://github.com/login/device/code",
    token_url: "https://github.com/login/oauth/access_token",
    scope: "read:user repo",
};
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
/// The token's name in `services::secrets`.
const SECRET: &str = "github:github.com";
/// Where earlier builds kept a browser sign-in's token, through `keyring`.
const LEGACY_SERVICE: &str = "dev.oscarperez.tinycoder";
const LEGACY_USER: &str = "github";

/// The OAuth App's client ID, from `TINY_CODER_GITHUB_CLIENT_ID`. Without it there is no browser
/// sign-in.
pub fn client_id() -> Option<String> {
    device_flow::app_id(
        "TINY_CODER_GITHUB_CLIENT_ID",
        option_env!("TINY_CODER_GITHUB_CLIENT_ID"),
    )
}

/// The connection `read_token` answers from.
static CURRENT: OnceLock<Arc<Github>> = OnceLock::new();

pub fn install(github: Arc<Github>) {
    let _ = CURRENT.set(github);
}

/// The token every GitHub call signs with, `None` when not connected or it can't be read. It may
/// run `gh` or the Keychain, so it blocks.
pub fn read_token() -> Option<String> {
    CURRENT.get()?.token()
}

/// What `github.json` keeps.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    login: String,
    name: Option<String>,
    method: ConnectionMethod,
}

/// Who a token belongs to and what it may do.
struct Account {
    login: String,
    name: Option<String>,
    can_write: Option<bool>,
    expires_at: Option<String>,
}

enum AccountError {
    Refused,
    Other(AppError),
}

pub struct Github {
    file: PathBuf,
    saved: Mutex<Option<Saved>>,
    secrets: Arc<dyn Secrets>,
    flow: DeviceFlow,
    /// One move of an earlier build's token at a time.
    moving: Mutex<()>,
}

impl Github {
    /// `legacy_login` is the one `profile.json` of an earlier build has, which counts until there
    /// is a `github.json`. That one holds `null` once disconnected.
    pub fn load(file: PathBuf, secrets: Arc<dyn Secrets>, legacy_login: Option<String>) -> Self {
        let saved = match fs::read_to_string(&file) {
            Ok(raw) => serde_json::from_str::<Option<Saved>>(&raw)
                .ok()
                .flatten(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => legacy_login.map(|login| Saved {
                login,
                name: None,
                // How an earlier build told them apart.
                method: if client_id().is_some() {
                    ConnectionMethod::Browser
                } else {
                    ConnectionMethod::Cli
                },
            }),
            Err(e) => {
                log::warn!("couldn't read github.json: {e}");
                None
            }
        };
        if saved.as_ref().map(|s| s.method) == Some(ConnectionMethod::Cli) {
            // `gh` is only asked when something needs the token.
            github_cli::connect(None);
        }
        Self {
            file,
            saved: Mutex::new(saved),
            secrets,
            flow: DeviceFlow::default(),
            moving: Mutex::new(()),
        }
    }

    fn token(&self) -> Option<String> {
        let method = self.current()?.method;
        match method {
            ConnectionMethod::Cli => github_cli::session_token(),
            ConnectionMethod::Token | ConnectionMethod::Browser => {
                self.kept_token(method).ok().flatten()
            }
        }
    }

    /// The token the app keeps. A browser sign-in of an earlier build is moved on first use.
    fn kept_token(&self, method: ConnectionMethod) -> AppResult<Option<String>> {
        if let Some(token) = self.secrets.get(SECRET)? {
            return Ok(Some(token));
        }
        if method != ConnectionMethod::Browser {
            return Ok(None);
        }
        let _moving = self.moving.lock().map_err(AppError::internal)?;
        // Another call may have moved it while this one waited.
        if let Some(token) = self.secrets.get(SECRET)? {
            return Ok(Some(token));
        }
        let entry = legacy_entry()?;
        match entry.get_password() {
            Ok(token) => {
                match self.secrets.set(SECRET, &token) {
                    Ok(()) => forget_legacy(),
                    Err(e) => log::warn!("couldn't move the GitHub token: {e}"),
                }
                Ok(Some(token))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => {
                log::warn!("couldn't read the GitHub token: {e}");
                Err(AppError::InvalidInput(
                    "Couldn't use the Keychain. Unlock it and try again.".into(),
                ))
            }
        }
    }

    fn saved(&self) -> Option<Saved> {
        self.saved.lock().ok()?.clone()
    }

    /// The saved connection. Without a `github.json`, an earlier build's was taken for a browser
    /// sign-in, but with no token kept for one it was `gh`'s.
    fn current(&self) -> Option<Saved> {
        let saved = self.saved()?;
        if saved.method != ConnectionMethod::Browser
            || self.file.exists()
            || !matches!(self.kept_token(saved.method), Ok(None))
        {
            return Some(saved);
        }
        let mut current = self.saved.lock().ok()?;
        if current.as_ref() == Some(&saved) {
            github_cli::connect(None);
            *current = Some(Saved {
                method: ConnectionMethod::Cli,
                ..saved
            });
        }
        current.clone()
    }

    fn lock(&self) -> AppResult<MutexGuard<'_, Option<Saved>>> {
        self.saved.lock().map_err(AppError::internal)
    }

    fn blank(&self, state: ConnectionState) -> ConnectionStatus {
        ConnectionStatus::new(Forge::Github, state, HOST, client_id().is_some())
    }

    fn of(&self, state: ConnectionState, saved: &Saved) -> ConnectionStatus {
        ConnectionStatus {
            method: Some(saved.method),
            login: Some(saved.login.clone()),
            name: saved.name.clone(),
            ..self.blank(state)
        }
    }

    fn needs(&self, needs: CliNeeds) -> ConnectionStatus {
        ConnectionStatus {
            method: Some(ConnectionMethod::Cli),
            needs: Some(needs),
            ..self.blank(ConnectionState::Disconnected)
        }
    }

    /// Saves a checked sign-in. `token` is the one to keep, none for `gh`'s.
    fn save(
        &self,
        current: &mut Option<Saved>,
        account: Account,
        method: ConnectionMethod,
        token: Option<&str>,
    ) -> AppResult<ConnectionStatus> {
        let had_secret = current
            .as_ref()
            .is_some_and(|saved| saved.method != ConnectionMethod::Cli);
        match token {
            Some(token) => self.secrets.set(SECRET, token)?,
            None if had_secret => self.secrets.delete(SECRET)?,
            None => {}
        }
        let saved = Saved {
            login: account.login,
            name: account.name,
            method,
        };
        write_json(&self.file, &Some(&saved))?;
        forget_legacy();
        if method != ConnectionMethod::Cli {
            github_cli::disconnect();
        }
        let status = ConnectionStatus {
            can_write: account.can_write,
            expires_at: account.expires_at,
            ..self.of(ConnectionState::Connected, &saved)
        };
        *current = Some(saved);
        Ok(status)
    }

    /// Keeps a changed username or name, unless the connection changed meanwhile.
    fn rename(&self, from: &Saved, to: Saved) {
        let Ok(mut current) = self.saved.lock() else {
            return;
        };
        if current.as_ref() != Some(from) {
            return;
        }
        if let Err(e) = write_json(&self.file, &Some(&to)) {
            log::warn!("couldn't save github.json: {e}");
        }
        *current = Some(to);
    }
}

impl Connector for Github {
    fn status(&self) -> ConnectionStatus {
        let Some(saved) = self.current() else {
            return self.blank(ConnectionState::Disconnected);
        };
        let failed = |state, needs, detail: Option<String>| ConnectionStatus {
            needs,
            detail,
            ..self.of(state, &saved)
        };
        let token = match saved.method {
            // Asked afresh: the user may have signed out or switched account.
            ConnectionMethod::Cli => match GithubCli.token() {
                Ok(token) => {
                    github_cli::connect(Some(token.clone()));
                    token
                }
                Err(e) => {
                    github_cli::connect(None);
                    return match cli_needs(&e) {
                        Some(needs) => failed(ConnectionState::Expired, Some(needs), None),
                        None => failed(ConnectionState::Unreachable, None, Some(e.to_string())),
                    };
                }
            },
            method => match self.kept_token(method) {
                Ok(Some(token)) => token,
                Ok(None) => {
                    let why = "The token is gone from the Keychain.".to_string();
                    return failed(ConnectionState::Expired, None, Some(why));
                }
                // A locked Keychain is not a lost sign-in.
                Err(e) => return failed(ConnectionState::Unreachable, None, Some(e.to_string())),
            },
        };
        match account(&token) {
            Ok(account) => {
                let now = Saved {
                    login: account.login,
                    name: account.name,
                    method: saved.method,
                };
                if now != saved {
                    self.rename(&saved, now.clone());
                }
                ConnectionStatus {
                    can_write: account.can_write,
                    expires_at: account.expires_at,
                    ..self.of(ConnectionState::Connected, &now)
                }
            }
            Err(AccountError::Refused) => failed(ConnectionState::Expired, None, None),
            Err(AccountError::Other(e)) => {
                failed(ConnectionState::Unreachable, None, Some(e.to_string()))
            }
        }
    }

    fn connect_token(&self, _: &str, token: &str) -> AppResult<ConnectionStatus> {
        let token = token.trim();
        if !check_key(token) {
            return Err(AppError::InvalidInput("That isn't a GitHub token".into()));
        }
        self.flow.cancel();
        let account = account(token).map_err(|e| match e {
            AccountError::Refused => AppError::InvalidInput("GitHub refused that token".into()),
            AccountError::Other(e) => e,
        })?;
        let mut current = self.lock()?;
        self.save(&mut current, account, ConnectionMethod::Token, Some(token))
    }

    fn connect_cli(&self, _: &str) -> AppResult<ConnectionStatus> {
        self.flow.cancel();
        let token = match GithubCli.token() {
            Ok(token) => token,
            Err(e) => return cli_needs(&e).map(|needs| self.needs(needs)).ok_or(e),
        };
        let account = match account(&token) {
            Ok(account) => account,
            Err(AccountError::Refused) => return Ok(self.needs(CliNeeds::Login)),
            Err(AccountError::Other(e)) => return Err(e),
        };
        let mut current = self.lock()?;
        let status = self.save(&mut current, account, ConnectionMethod::Cli, None)?;
        github_cli::connect(Some(token));
        Ok(status)
    }

    fn start_sign_in(&self, _: &str) -> AppResult<DeviceFlowInfo> {
        let client_id = client_id().ok_or_else(|| {
            AppError::InvalidInput("GitHub sign-in isn't set up in this build".into())
        })?;
        let http = ureq::Agent::config_builder()
            .timeout_global(Some(REQUEST_TIMEOUT))
            .max_redirects(0)
            .max_redirects_will_error(false)
            .http_status_as_error(false)
            .build()
            .into();
        self.flow.start(&ENDPOINTS, client_id, http)
    }

    fn wait_sign_in(&self) -> AppResult<SignInResult> {
        let (grant, flow) = match self.flow.wait()? {
            Outcome::Authorized { grant, flow } => (grant, flow),
            Outcome::Denied => return Ok(SignInResult::without_connection(LoginOutcome::Denied)),
            Outcome::Expired => return Ok(SignInResult::without_connection(LoginOutcome::Expired)),
            Outcome::Cancelled => {
                return Ok(SignInResult::without_connection(LoginOutcome::Cancelled))
            }
        };
        let account = account(&grant.access_token).map_err(|e| match e {
            AccountError::Refused => AppError::Network("GitHub refused this sign-in".into()),
            AccountError::Other(e) => e,
        })?;
        let mut current = self.lock()?;
        // Another way of connecting cancels before it takes the lock.
        if !self.flow.is_current(flow) {
            return Ok(SignInResult::without_connection(LoginOutcome::Cancelled));
        }
        let status = self.save(
            &mut current,
            account,
            ConnectionMethod::Browser,
            Some(&grant.access_token),
        )?;
        self.flow.finish(flow);
        Ok(SignInResult {
            outcome: LoginOutcome::Connected,
            status: Some(status),
        })
    }

    fn cancel_sign_in(&self) {
        self.flow.cancel();
    }

    fn verification_uri(&self) -> AppResult<String> {
        self.flow.verification_uri()
    }

    fn token_page(&self, _: &str) -> AppResult<String> {
        Ok(TOKEN_PAGE.to_string())
    }

    fn disconnect(&self) -> AppResult<ConnectionStatus> {
        self.flow.cancel();
        let mut current = self.lock()?;
        if current
            .as_ref()
            .is_some_and(|saved| saved.method != ConnectionMethod::Cli)
        {
            self.secrets.delete(SECRET)?;
        }
        forget_legacy();
        write_json(&self.file, &None::<Saved>)?;
        *current = None;
        github_cli::disconnect();
        Ok(self.blank(ConnectionState::Disconnected))
    }
}

/// Who `token` belongs to, which also proves GitHub still takes it.
fn account(token: &str) -> Result<Account, AccountError> {
    let http: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(REQUEST_TIMEOUT))
        .http_status_as_error(false)
        .build()
        .into();
    let unreachable = |e: ureq::Error| {
        log::warn!("github request failed: {e}");
        AccountError::Other(AppError::Network("Can't reach GitHub".into()))
    };
    let mut response = http
        .get(USER_URL)
        .header("Authorization", &format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "tiny-coder")
        .call()
        .map_err(unreachable)?;
    let status = response.status().as_u16();
    if status == 401 {
        github_api::refuse(token);
        return Err(AccountError::Refused);
    }
    if !response.status().is_success() {
        log::warn!("github answered {status}");
        return Err(AccountError::Other(github_api::limit_error(
            response.headers(),
            "Can't reach GitHub",
        )));
    }
    github_api::accept(token);
    // A fine-grained token lists no scopes, so nothing can be told of it.
    let can_write = response
        .headers()
        .get("x-oauth-scopes")
        .and_then(|scopes| scopes.to_str().ok())
        .map(|scopes| github_api::can_write(Some(scopes)));
    let expires_at = response
        .headers()
        .get("github-authentication-token-expiration")
        .and_then(|value| value.to_str().ok())
        .and_then(expiry_day);
    let user: serde_json::Value = response.body_mut().read_json().map_err(unreachable)?;
    let text = |key: &str| {
        user[key]
            .as_str()
            .filter(|t| !t.is_empty())
            .map(String::from)
    };
    let login = text("login").ok_or_else(|| {
        AccountError::Other(AppError::Network(
            "GitHub didn't return your username".into(),
        ))
    })?;
    Ok(Account {
        login,
        name: text("name"),
        can_write,
        expires_at,
    })
}

/// The day of GitHub's expiry header, such as `2027-01-31 12:00:00 UTC`.
fn expiry_day(value: &str) -> Option<String> {
    let day = value.get(..10)?;
    let shaped = day.bytes().enumerate().all(|(i, b)| match i {
        4 | 7 => b == b'-',
        _ => b.is_ascii_digit(),
    });
    shaped.then(|| day.to_string())
}

/// What `gh` is missing, by how asking for its token failed.
fn cli_needs(error: &AppError) -> Option<CliNeeds> {
    match error {
        AppError::NotFound(_) => Some(CliNeeds::Install),
        AppError::InvalidInput(_) => Some(CliNeeds::Login),
        _ => None,
    }
}

fn legacy_entry() -> AppResult<keyring::Entry> {
    keyring::Entry::new(LEGACY_SERVICE, LEGACY_USER).map_err(AppError::internal)
}

/// Removes the token of an earlier build. Only a build with a browser sign-in could have one, and
/// the others never open the Keychain this way.
fn forget_legacy() {
    if client_id().is_none() {
        return;
    }
    if let Ok(entry) = legacy_entry() {
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(e) => log::warn!("couldn't delete the old GitHub token: {e}"),
        }
    }
}
