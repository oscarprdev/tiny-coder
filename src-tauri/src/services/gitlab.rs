//! GitLab, on gitlab.com or a self-managed host: the connection and the client every call goes
//! through. The token comes from the user's `glab`, read when needed and only kept in memory, or
//! is one they pasted or signed in for in the browser (gitlab.com), kept in the Keychain. It only
//! ever goes to its own host. `gitlab.json` says which host and how, never the token. Plain Rust,
//! no Tauri types.

use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;
use ureq::tls::{RootCerts, TlsConfig};

use crate::error::{AppError, AppResult};
use crate::models::Forge;
use crate::services::connector::{
    write_json, CliNeeds, ConnectionMethod, ConnectionState, ConnectionStatus, Connector,
    SignInResult,
};
use crate::services::device_flow::{
    self, DeviceFlow, DeviceFlowInfo, Endpoints, Grant, Outcome,
};
use crate::services::process::{command, locate, run_with_timeout};
use crate::services::provider::LoginOutcome;
use crate::services::secrets::{check_key, Secrets};

const DEFAULT_HOST: &str = "gitlab.com";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
/// `glab` may refresh a sign-in before it answers.
const GLAB_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a token of `glab` is used before it is asked again.
const GLAB_FRESH: Duration = Duration::from_secs(5 * 60);
/// These win over `glab`'s sign-in for whatever host is asked, so one host's token could go to
/// another.
const GLAB_OVERRIDES: &[&str] = &[
    "GITLAB_TOKEN",
    "GITLAB_ACCESS_TOKEN",
    "OAUTH_TOKEN",
    "GITLAB_REPO",
    "GITLAB_URI",
    "GL_HOST",
];
/// Scopes that give no access to the API's merge requests.
const NO_API_SCOPES: &[&str] = &[
    "read_user",
    "read_repository",
    "write_repository",
    "read_registry",
    "write_registry",
];
/// Diffs of a large merge request are big.
const MAX_BODY: u64 = 50 * 1024 * 1024;
/// Pages of 100 that `get_all` reads at most.
const MAX_PAGES: usize = 10;
/// A browser sign-in's token is renewed this many seconds before it stops working.
const REFRESH_MARGIN: u64 = 60;
static ENDPOINTS: Endpoints = Endpoints {
    name: "GitLab",
    device_url: "https://gitlab.com/oauth/authorize_device",
    token_url: "https://gitlab.com/oauth/token",
    scope: "api",
};

/// The OAuth application's ID on gitlab.com, from `TINY_CODER_GITLAB_CLIENT_ID`. Without it there
/// is no browser sign-in.
pub fn client_id() -> Option<String> {
    device_flow::app_id(
        "TINY_CODER_GITLAB_CLIENT_ID",
        option_env!("TINY_CODER_GITLAB_CLIENT_ID"),
    )
}

/// How a connection signs in, as `gitlab.json` says it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum GitlabMethod {
    Glab,
    Token,
    Browser,
}

impl From<GitlabMethod> for ConnectionMethod {
    fn from(method: GitlabMethod) -> Self {
        match method {
            GitlabMethod::Glab => ConnectionMethod::Cli,
            GitlabMethod::Token => ConnectionMethod::Token,
            GitlabMethod::Browser => ConnectionMethod::Browser,
        }
    }
}

/// What `gitlab.json` keeps.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    host: String,
    login: String,
    name: Option<String>,
    method: GitlabMethod,
}

#[derive(Clone)]
struct Token {
    value: String,
    /// Signed in from a browser: it can't read what a personal token says of itself.
    oauth: bool,
}

struct Kept {
    host: String,
    token: Token,
    until: Instant,
}

/// A browser sign-in: its access token stops working after about two hours, and each refresh
/// replaces the refresh token too.
#[derive(Clone)]
struct Session {
    access: String,
    refresh: String,
    /// Seconds since 1970.
    expires_at: u64,
}

impl Session {
    fn of(grant: Grant) -> Option<Self> {
        Some(Self {
            expires_at: now() + grant.expires_in?,
            access: grant.access_token,
            refresh: grant.refresh_token?,
        })
    }

    /// Reads what `keep` writes.
    fn parse(kept: &str) -> Option<Self> {
        let mut parts = kept.split(':');
        let session = Self {
            access: parts.next()?.to_string(),
            refresh: parts.next()?.to_string(),
            expires_at: parts.next()?.parse().ok()?,
        };
        parts.next().is_none().then_some(session)
    }

    /// As one Keychain item, so the three are never out of step.
    fn keep(&self) -> String {
        format!("{}:{}:{}", self.access, self.refresh, self.expires_at)
    }
}

/// Why a browser sign-in gave no token.
enum NoSession {
    Expired,
    Unreachable(String),
}

/// Why `glab` gave no token.
#[derive(Debug)]
enum NoToken {
    Install,
    Login,
    Other(String),
}

/// Who a token belongs to and what it may do.
struct Account {
    login: String,
    name: Option<String>,
    can_write: Option<bool>,
    expires_at: Option<String>,
    scopes: Vec<String>,
}

pub struct Gitlab {
    file: PathBuf,
    saved: Mutex<Option<Saved>>,
    secrets: Arc<dyn Secrets>,
    /// Also the lock: two `glab` at once can spoil the refresh of a browser sign-in.
    glab: Mutex<Option<Kept>>,
    /// The browser sign-in of a host. Also the lock: a refresh token works once.
    oauth: Mutex<Option<(String, Session)>>,
    flow: DeviceFlow,
    http: ureq::Agent,
}

impl Gitlab {
    pub fn load(file: PathBuf, secrets: Arc<dyn Secrets>) -> Self {
        let saved = fs::read_to_string(&file)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok());
        Self {
            file,
            saved: Mutex::new(saved),
            secrets,
            glab: Mutex::new(None),
            oauth: Mutex::new(None),
            flow: DeviceFlow::default(),
            http: agent(),
        }
    }

    /// The connected host, whether or not its sign-in still works.
    pub fn host(&self) -> Option<String> {
        self.saved().map(|saved| saved.host)
    }

    /// The client of `host`, only when that is the connected one. It may run `glab`, so it blocks.
    pub fn client(&self, host: &str) -> AppResult<Client> {
        let saved = self
            .saved()
            .filter(|saved| saved.host.eq_ignore_ascii_case(host))
            .ok_or_else(|| AppError::InvalidInput("Connect GitLab in Settings".into()))?;
        let reconnect = || AppError::Network("Reconnect GitLab in Settings".into());
        let token = match saved.method {
            GitlabMethod::Glab => self.glab_token(&saved.host).map_err(|_| reconnect())?,
            GitlabMethod::Browser => self.browser_token(&saved.host).map_err(|e| match e {
                NoSession::Expired => reconnect(),
                NoSession::Unreachable(why) => AppError::Network(why),
            })?,
            GitlabMethod::Token => Token {
                value: self
                    .secrets
                    .get(&account_key(&saved.host))?
                    .ok_or_else(reconnect)?,
                oauth: false,
            },
        };
        Ok(self.new_client(&saved.host, token.value))
    }

    fn browser_token(&self, host: &str) -> Result<Token, NoSession> {
        let locked = |_| NoSession::Unreachable("Something went wrong with the sign-in.".into());
        let mut kept = self.oauth.lock().map_err(locked)?;
        let session = match kept.as_ref().filter(|(of, _)| of == host) {
            Some((_, session)) => session.clone(),
            None => match self.secrets.get(&account_key(host)) {
                Ok(value) => value
                    .as_deref()
                    .and_then(Session::parse)
                    .ok_or(NoSession::Expired)?,
                // A locked Keychain is not a lost sign-in.
                Err(e) => return Err(NoSession::Unreachable(e.to_string())),
            },
        };
        let session = if now() + REFRESH_MARGIN < session.expires_at {
            session
        } else {
            let session = self.refresh(&session)?;
            // Kept in memory also when the Keychain fails: the old refresh token is spent.
            if let Err(e) = self.secrets.set(&account_key(host), &session.keep()) {
                log::warn!("couldn't save the GitLab sign-in: {e}");
            }
            session
        };
        let value = session.access.clone();
        *kept = Some((host.to_string(), session));
        Ok(Token { value, oauth: true })
    }

    fn refresh(&self, session: &Session) -> Result<Session, NoSession> {
        let client_id = client_id().ok_or(NoSession::Expired)?;
        let form = [
            ("client_id", client_id.as_str()),
            ("refresh_token", session.refresh.as_str()),
            ("grant_type", "refresh_token"),
        ];
        let body = device_flow::post_form(&self.http, "GitLab", ENDPOINTS.token_url, &form)
            .map_err(|e| NoSession::Unreachable(e.to_string()))?;
        if body["error"] == "invalid_grant" {
            return Err(NoSession::Expired);
        }
        Grant::parse(&body)
            .and_then(Session::of)
            .ok_or_else(|| NoSession::Unreachable("GitLab couldn't renew the sign-in".into()))
    }

    fn blank(&self, state: ConnectionState, host: &str) -> ConnectionStatus {
        ConnectionStatus::new(Forge::Gitlab, state, host, client_id().is_some())
    }

    fn of(&self, state: ConnectionState, saved: &Saved) -> ConnectionStatus {
        ConnectionStatus {
            method: Some(saved.method.into()),
            login: Some(saved.login.clone()),
            name: saved.name.clone(),
            ..self.blank(state, &saved.host)
        }
    }

    fn connected(&self, saved: &Saved, account: Account) -> ConnectionStatus {
        ConnectionStatus {
            can_write: account.can_write,
            expires_at: account.expires_at,
            ..self.of(ConnectionState::Connected, saved)
        }
    }

    fn needs(&self, host: &str, needs: CliNeeds) -> ConnectionStatus {
        ConnectionStatus {
            method: Some(ConnectionMethod::Cli),
            needs: Some(needs),
            ..self.blank(ConnectionState::Disconnected, host)
        }
    }

    /// Asks `host` who `token` is and whether it can use the API.
    fn check(&self, host: &str, token: &Token) -> Result<Account, Failure> {
        let client = self.new_client(host, token.value.clone());
        let account = client.account(token.oauth)?;
        let scopes = &account.scopes;
        if !scopes.is_empty() && scopes.iter().all(|s| NO_API_SCOPES.contains(&s.as_str())) {
            return Err(Failure {
                status: None,
                error: needs_api_scope(),
                location: None,
            });
        }
        Ok(account)
    }

    /// Saves a checked sign-in. `secret` is what to keep of it, none for `glab`'s.
    fn save(
        &self,
        current: &mut MutexGuard<'_, Option<Saved>>,
        host: String,
        account: Account,
        method: GitlabMethod,
        secret: Option<&str>,
    ) -> AppResult<ConnectionStatus> {
        // A refresh under way must not write over what is saved here.
        let mut oauth = self.oauth.lock().map_err(AppError::internal)?;
        if let Some(secret) = secret {
            self.secrets.set(&account_key(&host), secret)?;
        }
        let saved = Saved {
            host,
            login: account.login.clone(),
            name: account.name.clone(),
            method,
        };
        write_json(&self.file, &saved)?;
        *oauth = None;
        let before = current.replace(saved.clone());
        // The token of the connection this one replaces.
        if let Some(old) = before.filter(|old| {
            old.method != GitlabMethod::Glab && (old.host != saved.host || secret.is_none())
        }) {
            if let Err(e) = self.secrets.delete(&account_key(&old.host)) {
                log::warn!("couldn't delete the old GitLab token: {e}");
            }
        }
        Ok(self.connected(&saved, account))
    }

    fn lock(&self) -> AppResult<MutexGuard<'_, Option<Saved>>> {
        self.saved.lock().map_err(AppError::internal)
    }

    /// What to say when a sign-in being connected didn't pass its check.
    fn refusal_of(host: &str, failure: Failure) -> AppError {
        match failure.status {
            Some(403) => needs_api_scope(),
            Some(404) => not_gitlab(host),
            Some(300..=399) => match failure.location.as_deref() {
                Some(to) => AppError::Network(format!("{host} sends you to {to}")),
                None => not_gitlab(host),
            },
            _ => failure.error,
        }
    }

    fn saved(&self) -> Option<Saved> {
        self.saved.lock().ok()?.clone()
    }

    /// Keeps a changed username or name, unless the connection changed meanwhile.
    fn rename(&self, from: &Saved, to: Saved) {
        let Ok(mut current) = self.saved.lock() else {
            return;
        };
        if current.as_ref() != Some(from) {
            return;
        }
        if let Err(e) = write_json(&self.file, &to) {
            log::warn!("couldn't save gitlab.json: {e}");
        }
        *current = Some(to);
    }

    fn new_client(&self, host: &str, token: String) -> Client {
        Client {
            http: self.http.clone(),
            base: format!("https://{host}"),
            host: host.to_string(),
            token,
        }
    }

    /// Drops the token kept from `glab`.
    fn forget(&self) {
        if let Ok(mut kept) = self.glab.lock() {
            *kept = None;
        }
    }

    fn glab_token(&self, host: &str) -> Result<Token, NoToken> {
        let mut kept = self
            .glab
            .lock()
            .map_err(|_| NoToken::Other("Something went wrong with glab.".into()))?;
        if let Some(kept) = kept
            .as_ref()
            .filter(|k| k.host == host && Instant::now() < k.until)
        {
            return Ok(kept.token.clone());
        }
        let bin = locate("glab", &[".local/bin"]).ok_or(NoToken::Install)?;
        let mut cmd = command(&bin);
        // Outside any repository, or `glab` takes the host from its remote.
        cmd.args(["auth", "credential-helper"])
            .current_dir("/")
            .env("GITLAB_HOST", host);
        for name in GLAB_OVERRIDES {
            cmd.env_remove(name);
        }
        let stdout = run_with_timeout(cmd, None, GLAB_TIMEOUT)
            .map_err(|_| NoToken::Other("glab didn't answer. Try again.".into()))?;
        let (token, lifetime) = parse_glab(&stdout, host, OffsetDateTime::now_utc())?;
        *kept = Some(Kept {
            host: host.to_string(),
            token: token.clone(),
            until: Instant::now() + lifetime,
        });
        Ok(token)
    }
}

impl Connector for Gitlab {
    fn status(&self) -> ConnectionStatus {
        let Some(saved) = self.saved() else {
            return self.blank(ConnectionState::Disconnected, DEFAULT_HOST);
        };
        let failed = |state, needs, detail: Option<String>| ConnectionStatus {
            needs,
            detail,
            ..self.of(state, &saved)
        };
        let token = match saved.method {
            GitlabMethod::Glab => {
                // Asked afresh: the user may have signed out or switched account.
                self.forget();
                match self.glab_token(&saved.host) {
                    Ok(token) => token,
                    Err(NoToken::Install) => {
                        return failed(ConnectionState::Expired, Some(CliNeeds::Install), None)
                    }
                    Err(NoToken::Login) => {
                        return failed(ConnectionState::Expired, Some(CliNeeds::Login), None)
                    }
                    Err(NoToken::Other(why)) => {
                        return failed(ConnectionState::Unreachable, None, Some(why))
                    }
                }
            }
            GitlabMethod::Browser => match self.browser_token(&saved.host) {
                Ok(token) => token,
                Err(NoSession::Expired) => return failed(ConnectionState::Expired, None, None),
                Err(NoSession::Unreachable(why)) => {
                    return failed(ConnectionState::Unreachable, None, Some(why))
                }
            },
            GitlabMethod::Token => match self.secrets.get(&account_key(&saved.host)) {
                Ok(Some(value)) => Token {
                    value,
                    oauth: false,
                },
                Ok(None) => {
                    let why = "The token is gone from the Keychain.".to_string();
                    return failed(ConnectionState::Expired, None, Some(why));
                }
                // A locked Keychain is not a lost sign-in.
                Err(e) => return failed(ConnectionState::Unreachable, None, Some(e.to_string())),
            },
        };
        let client = self.new_client(&saved.host, token.value);
        match client.account(token.oauth) {
            Ok(account) => {
                let now = Saved {
                    login: account.login.clone(),
                    name: account.name.clone(),
                    ..saved.clone()
                };
                if now != saved {
                    self.rename(&saved, now.clone());
                }
                self.connected(&now, account)
            }
            Err(failure) => match failure.status {
                Some(401 | 403) => failed(ConnectionState::Expired, None, None),
                _ => failed(
                    ConnectionState::Unreachable,
                    None,
                    Some(failure.error.to_string()),
                ),
            },
        }
    }

    fn connect_token(&self, host: &str, token: &str) -> AppResult<ConnectionStatus> {
        let host = parse_host(host)?;
        let value = token.trim().to_string();
        if !check_key(&value) {
            return Err(AppError::InvalidInput("That isn't a GitLab token".into()));
        }
        self.flow.cancel();
        let token = Token {
            value,
            oauth: false,
        };
        let account = self
            .check(&host, &token)
            .map_err(|failure| match failure.status {
                Some(401) => AppError::InvalidInput("GitLab refused that token".into()),
                _ => Self::refusal_of(&host, failure),
            })?;
        let mut current = self.lock()?;
        self.save(
            &mut current,
            host,
            account,
            GitlabMethod::Token,
            Some(&token.value),
        )
    }

    fn connect_cli(&self, host: &str) -> AppResult<ConnectionStatus> {
        let host = parse_host(host)?;
        self.flow.cancel();
        self.forget();
        let token = match self.glab_token(&host) {
            Ok(token) => token,
            Err(NoToken::Install) => return Ok(self.needs(&host, CliNeeds::Install)),
            Err(NoToken::Login) => return Ok(self.needs(&host, CliNeeds::Login)),
            Err(NoToken::Other(why)) => return Err(AppError::Network(why)),
        };
        let account = match self.check(&host, &token) {
            Ok(account) => account,
            Err(failure) if failure.status == Some(401) => {
                return Ok(self.needs(&host, CliNeeds::Login))
            }
            Err(failure) => return Err(Self::refusal_of(&host, failure)),
        };
        let mut current = self.lock()?;
        self.save(&mut current, host, account, GitlabMethod::Glab, None)
    }

    fn start_sign_in(&self, host: &str) -> AppResult<DeviceFlowInfo> {
        if parse_host(host)? != DEFAULT_HOST {
            return Err(AppError::InvalidInput(
                "Browser sign-in is only for gitlab.com".into(),
            ));
        }
        let client_id = client_id().ok_or_else(|| {
            AppError::InvalidInput("GitLab sign-in isn't set up in this build".into())
        })?;
        self.flow.start(&ENDPOINTS, client_id, self.http.clone())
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
        let session = Session::of(grant)
            .filter(|session| check_key(&session.keep()))
            .ok_or_else(|| AppError::Network("GitLab's sign-in answer isn't usable".into()))?;
        let token = Token {
            value: session.access.clone(),
            oauth: true,
        };
        let account = self
            .check(DEFAULT_HOST, &token)
            .map_err(|failure| Self::refusal_of(DEFAULT_HOST, failure))?;
        let mut current = self.lock()?;
        // Another way of connecting cancels before it takes the lock.
        if !self.flow.is_current(flow) {
            return Ok(SignInResult::without_connection(LoginOutcome::Cancelled));
        }
        let status = self.save(
            &mut current,
            DEFAULT_HOST.to_string(),
            account,
            GitlabMethod::Browser,
            Some(&session.keep()),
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

    fn token_page(&self, host: &str) -> AppResult<String> {
        token_page(host)
    }

    fn disconnect(&self) -> AppResult<ConnectionStatus> {
        self.flow.cancel();
        let mut current = self.lock()?;
        let mut oauth = self.oauth.lock().map_err(AppError::internal)?;
        let host = match current.as_ref() {
            Some(saved) => {
                if saved.method != GitlabMethod::Glab {
                    self.secrets.delete(&account_key(&saved.host))?;
                }
                saved.host.clone()
            }
            None => DEFAULT_HOST.to_string(),
        };
        match fs::remove_file(&self.file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
            _ => {}
        }
        *current = None;
        *oauth = None;
        self.forget();
        Ok(self.blank(ConnectionState::Disconnected, &host))
    }
}

/// The page where a personal access token with the `api` scope is made.
fn token_page(host: &str) -> AppResult<String> {
    let host = parse_host(host)?;
    Ok(format!(
        "https://{host}/-/user_settings/personal_access_tokens?name=Tiny+Coder&scopes=api"
    ))
}

/// A host, with its port when it has one, from what the user typed: a bare one or an https address.
fn parse_host(input: &str) -> AppResult<String> {
    let refuse = |why: &str| Err(AppError::InvalidInput(why.into()));
    let text = input.trim().to_ascii_lowercase();
    if text.starts_with("http://") {
        return refuse("GitLab needs https");
    }
    let text = text.strip_prefix("https://").unwrap_or(&text);
    let text = text.trim_end_matches('/');
    if text.contains('/') {
        return refuse("Enter only the host. A GitLab under a path isn't supported.");
    }
    if text.contains('@') {
        return refuse("Enter only the host, without a username");
    }
    let (name, port) = match text.split_once(':') {
        Some((name, port)) => (name, Some(port)),
        None => (text, None),
    };
    let named = name.starts_with(|c: char| c.is_ascii_alphanumeric())
        && name.ends_with(|c: char| c.is_ascii_alphanumeric())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
    let numbered = port.map_or(true, |p| p.parse::<u16>().is_ok_and(|p| p > 0));
    if !named || !numbered {
        return refuse("Enter a host such as gitlab.com");
    }
    Ok(match port {
        Some("443") | None => name.to_string(),
        Some(port) => format!("{name}:{port}"),
    })
}

/// Reads what `glab auth credential-helper` prints, which exits 0 also on an error. Returns the
/// token and how long to keep it.
fn parse_glab(
    stdout: &str,
    host: &str,
    now: OffsetDateTime,
) -> Result<(Token, Duration), NoToken> {
    // One too old for the command prints its help.
    let answer: Value = serde_json::from_str(stdout.trim()).map_err(|_| NoToken::Install)?;
    if answer["type"] != "success" {
        let message = answer["message"].as_str().unwrap_or_default();
        if answer["code"] == "not_authenticated" || message.contains("not authenticated") {
            return Err(NoToken::Login);
        }
        let why: String = message.chars().take(200).collect();
        return Err(NoToken::Other(if why.is_empty() {
            "glab couldn't give its sign-in.".into()
        } else {
            why
        }));
    }
    let instance = answer["instance_url"].as_str().unwrap_or_default();
    if !instance
        .trim_end_matches('/')
        .eq_ignore_ascii_case(&format!("https://{host}"))
    {
        return Err(NoToken::Login);
    }
    let value = answer["token"]["token"].as_str().unwrap_or_default();
    if !check_key(value) {
        return Err(NoToken::Login);
    }
    let oauth = answer["token"]["type"]
        .as_str()
        .is_some_and(|kind| kind.contains("oauth"));
    let left = answer["token"]["expiry_timestamp"]
        .as_str()
        .and_then(|at| OffsetDateTime::parse(at, &Rfc3339).ok())
        .map(|at| Duration::try_from(at - now).unwrap_or_default());
    let token = Token {
        value: value.to_string(),
        oauth,
    };
    Ok((token, left.map_or(GLAB_FRESH, |left| left.min(GLAB_FRESH))))
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

fn account_key(host: &str) -> String {
    format!("gitlab:{host}")
}

fn needs_api_scope() -> AppError {
    AppError::InvalidInput("That token needs the api or read_api scope".into())
}

fn not_gitlab(host: &str) -> AppError {
    AppError::Network(format!("{host} isn't a GitLab server"))
}

/// For requests that carry a key of the user's: also those of the MCP servers.
pub fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(REQUEST_TIMEOUT))
        // The token goes to its own host only: a redirect is answered, not followed.
        .max_redirects(0)
        .max_redirects_will_error(false)
        // The body of a refusal says why.
        .http_status_as_error(false)
        // macOS's own list, so a company's certificate is trusted.
        .tls_config(
            TlsConfig::builder()
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .build()
        .into()
}

/// A path or a name as one segment of an API path, such as `group%2Fproject`.
pub fn encode(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                char::from(b).to_string()
            }
            b => format!("%{b:02X}"),
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
    Put,
}

/// What GitLab answered.
pub struct Answer {
    /// `Null` when it sent nothing.
    pub body: Value,
    /// The page after this one of a list.
    pub next_page: Option<String>,
}

/// A call that didn't work: GitLab's status, when it answered, and what to tell the user. The same
/// status means different things in different calls (401 on a merge is "not allowed"), so a
/// caller can say its own.
#[derive(Debug)]
pub struct Failure {
    pub status: Option<u16>,
    pub error: AppError,
    /// Where a redirect points.
    location: Option<String>,
}

impl From<Failure> for AppError {
    fn from(failure: Failure) -> Self {
        failure.error
    }
}

/// Calls to one host with one sign-in. Every one blocks.
pub struct Client {
    http: ureq::Agent,
    /// `https://<host>`.
    base: String,
    host: String,
    token: String,
}

impl Client {
    pub fn host(&self) -> &str {
        &self.host
    }

    /// `path` is under `/api/v4` and starts with `/`; put names in it through `encode`.
    pub fn get(&self, path: &str, query: &[(&str, &str)]) -> AppResult<Value> {
        Ok(self.send(Method::Get, path, query, None)?.body)
    }

    /// Every item of a list, up to 1000.
    pub fn get_all(&self, path: &str, query: &[(&str, &str)]) -> AppResult<Vec<Value>> {
        let mut items = Vec::new();
        let mut page = "1".to_string();
        for _ in 0..MAX_PAGES {
            let mut query = query.to_vec();
            query.extend([("per_page", "100"), ("page", page.as_str())]);
            let answer = self.send(Method::Get, path, &query, None)?;
            let Value::Array(more) = answer.body else {
                return Err(not_gitlab(&self.host));
            };
            items.extend(more);
            match answer.next_page {
                Some(next) => page = next,
                None => break,
            }
        }
        Ok(items)
    }

    pub fn post(&self, path: &str, body: &Value) -> AppResult<Value> {
        Ok(self.send(Method::Post, path, &[], Some(body))?.body)
    }

    pub fn put(&self, path: &str, body: &Value) -> AppResult<Value> {
        Ok(self.send(Method::Put, path, &[], Some(body))?.body)
    }

    /// The `data` of a GraphQL query.
    pub fn graphql(&self, query: &str, variables: Value) -> AppResult<Value> {
        let url = format!("{}/api/graphql", self.base);
        let body = json!({ "query": query, "variables": variables });
        let mut answer = self.request(Method::Post, &url, &[], Some(&body))?.body;
        if let Some(message) = answer["errors"][0]["message"].as_str() {
            return Err(AppError::Network(format!("GitLab: {message}")));
        }
        Ok(answer["data"].take())
    }

    pub fn send(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&Value>,
    ) -> Result<Answer, Failure> {
        let url = format!("{}/api/v4{path}", self.base);
        self.request(method, &url, query, body)
    }

    fn request(
        &self,
        method: Method,
        url: &str,
        query: &[(&str, &str)],
        body: Option<&Value>,
    ) -> Result<Answer, Failure> {
        // ureq drops this header on a redirect, which it wouldn't with `PRIVATE-TOKEN`.
        let auth = format!("Bearer {}", self.token);
        let empty = json!({});
        let body = body.unwrap_or(&empty);
        let sent = match method {
            Method::Get => with_query(self.http.get(url), query)
                .header("Authorization", &auth)
                .header("User-Agent", "tiny-coder")
                .call(),
            Method::Post => with_query(self.http.post(url), query)
                .header("Authorization", &auth)
                .header("User-Agent", "tiny-coder")
                .send_json(body),
            Method::Put => with_query(self.http.put(url), query)
                .header("Authorization", &auth)
                .header("User-Agent", "tiny-coder")
                .send_json(body),
        };
        let mut response = sent.map_err(|e| self.unreachable(None, e))?;
        let status = response.status().as_u16();
        let header = |name: &str| {
            let value = response.headers().get(name)?.to_str().ok()?;
            Some(value.to_string()).filter(|v| !v.is_empty())
        };
        let next_page = header("x-next-page");
        let location = header("location").and_then(|to| {
            let (_, rest) = to.split_once("://")?;
            Some(rest.split('/').next()?.to_string())
        });
        let retry_after = header("retry-after").and_then(|s| s.parse::<u64>().ok());
        let bytes = response
            .body_mut()
            .with_config()
            .limit(MAX_BODY)
            .read_to_vec()
            .map_err(|e| self.unreachable(Some(status), e))?;
        let body: Option<Value> = if bytes.is_empty() {
            Some(Value::Null)
        } else {
            serde_json::from_slice(&bytes).ok()
        };
        if (200..300).contains(&status) {
            return match body {
                Some(body) => Ok(Answer { body, next_page }),
                // A web page, such as a proxy's sign-in.
                None => Err(Failure {
                    status: Some(status),
                    error: not_gitlab(&self.host),
                    location,
                }),
            };
        }
        log::warn!("GitLab answered {status}");
        Err(Failure {
            status: Some(status),
            error: refusal(status, &body.unwrap_or_default(), &self.host, retry_after),
            location,
        })
    }

    fn unreachable(&self, status: Option<u16>, e: ureq::Error) -> Failure {
        log::warn!("GitLab request failed: {e}");
        let host = &self.host;
        Failure {
            status,
            error: AppError::Network(if e.to_string().contains("certificate") {
                format!("This Mac doesn't trust {host}'s certificate")
            } else {
                format!("Can't reach {host}")
            }),
            location: None,
        }
    }

    fn account(&self, oauth: bool) -> Result<Account, Failure> {
        let user = self.send(Method::Get, "/user", &[], None)?.body;
        let Some(login) = user["username"].as_str() else {
            return Err(Failure {
                status: None,
                error: not_gitlab(&self.host),
                location: None,
            });
        };
        // Only a personal token can read this. Without it nothing is known, which is fine.
        let about = if oauth {
            Value::Null
        } else {
            self.get("/personal_access_tokens/self", &[])
                .unwrap_or_default()
        };
        let scopes: Vec<String> = about["scopes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|s| s.as_str().map(String::from))
            .collect();
        let has = |scope: &str| scopes.iter().any(|s| s == scope);
        Ok(Account {
            login: login.to_string(),
            name: user["name"]
                .as_str()
                .filter(|n| !n.is_empty())
                .map(String::from),
            can_write: if has("api") {
                Some(true)
            } else if has("read_api") {
                Some(false)
            } else {
                None
            },
            expires_at: about["expires_at"].as_str().map(String::from),
            scopes,
        })
    }
}

fn with_query<B>(
    mut request: ureq::RequestBuilder<B>,
    query: &[(&str, &str)],
) -> ureq::RequestBuilder<B> {
    for (key, value) in query {
        request = request.query(*key, *value);
    }
    request
}

/// What to say of a status that is not a success.
fn refusal(status: u16, body: &Value, host: &str, retry_after: Option<u64>) -> AppError {
    let network = |message: &str| AppError::Network(message.to_string());
    match status {
        300..=399 => network("The project moved. Update its origin remote"),
        401 => network("Reconnect GitLab in Settings"),
        403 if body["error"] == "insufficient_scope" => network("Your token can only read"),
        404 => AppError::NotFound("GitLab can't find it".into()),
        429 => {
            let minutes = retry_after.unwrap_or(60).div_ceil(60).max(1);
            let unit = if minutes == 1 { "minute" } else { "minutes" };
            network(&format!("Try again in {minutes} {unit}"))
        }
        500.. => network(&format!("Can't reach {host}")),
        _ => network(
            &error_message(body).unwrap_or_else(|| format!("GitLab refused it ({status})")),
        ),
    }
}

/// GitLab's own words: a text, a list, or lists by field, under `message` or `error`.
fn error_message(body: &Value) -> Option<String> {
    fn words(value: &Value) -> Vec<String> {
        match value {
            Value::String(text) => vec![text.clone()],
            Value::Array(list) => list.iter().flat_map(words).collect(),
            Value::Object(fields) => fields
                .iter()
                .flat_map(|(field, value)| {
                    words(value)
                        .into_iter()
                        .map(move |text| format!("{field} {text}"))
                })
                .collect(),
            _ => Vec::new(),
        }
    }
    let said = [&body["message"], &body["error_description"], &body["error"]]
        .into_iter()
        .map(words)
        .find(|words| !words.is_empty())?;
    Some(said.join(", ").chars().take(300).collect())
}
