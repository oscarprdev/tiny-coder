//! GitLab, on gitlab.com or a self-managed host: the connection and the client every call goes
//! through. The token comes from the user's `glab`, read when needed and only kept in memory, or
//! is one they pasted, kept in the Keychain. It only ever goes to its own host. `gitlab.json` says
//! which host and how, never the token. Plain Rust, no Tauri types.

use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;
use ureq::tls::{RootCerts, TlsConfig};

use crate::error::{AppError, AppResult};
use crate::services::process::{command, locate, run_with_timeout};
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GitlabMethod {
    Glab,
    Token,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GitlabState {
    Connected,
    /// The sign-in no longer works, or `glab` has none any more.
    Expired,
    Unreachable,
    Disconnected,
}

/// What `glab` is missing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GitlabNeeds {
    Install,
    Login,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitlabStatus {
    pub state: GitlabState,
    pub method: Option<GitlabMethod>,
    pub needs: Option<GitlabNeeds>,
    /// The connected host, else the one last asked about.
    pub host: String,
    pub login: Option<String>,
    pub name: Option<String>,
    /// `None` when the sign-in doesn't say.
    pub can_write: Option<bool>,
    /// The day a pasted token stops working, `YYYY-MM-DD`.
    pub expires_at: Option<String>,
    /// Why it is not connected.
    pub detail: Option<String>,
}

impl GitlabStatus {
    fn new(state: GitlabState, host: &str) -> Self {
        Self {
            state,
            method: None,
            needs: None,
            host: host.to_string(),
            login: None,
            name: None,
            can_write: None,
            expires_at: None,
            detail: None,
        }
    }

    fn of(state: GitlabState, saved: &Saved) -> Self {
        Self {
            method: Some(saved.method),
            login: Some(saved.login.clone()),
            name: saved.name.clone(),
            ..Self::new(state, &saved.host)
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
            http: agent(),
        }
    }

    /// The connected host, whether or not its sign-in still works.
    #[allow(dead_code)] // Merge requests pick their provider by it.
    pub fn host(&self) -> Option<String> {
        self.saved().map(|saved| saved.host)
    }

    /// The client of `host`, only when that is the connected one. It may run `glab`, so it blocks.
    #[allow(dead_code)] // For merge requests.
    pub fn client(&self, host: &str) -> AppResult<Client> {
        let saved = self
            .saved()
            .filter(|saved| saved.host.eq_ignore_ascii_case(host))
            .ok_or_else(|| AppError::InvalidInput("Connect GitLab in Settings".into()))?;
        let reconnect = || AppError::Network("Reconnect GitLab in Settings".into());
        let token = match saved.method {
            GitlabMethod::Glab => self.glab_token(&saved.host).map_err(|_| reconnect())?,
            GitlabMethod::Token => Token {
                value: self
                    .secrets
                    .get(&account_key(&saved.host))?
                    .ok_or_else(reconnect)?,
                oauth: false,
            },
        };
        Ok(self.new_client(&saved.host, &saved.login, token.value))
    }

    /// Asks the host who the sign-in in use belongs to.
    pub fn status(&self) -> GitlabStatus {
        let Some(saved) = self.saved() else {
            return GitlabStatus::new(GitlabState::Disconnected, DEFAULT_HOST);
        };
        let failed = |state, needs, detail: Option<String>| GitlabStatus {
            needs,
            detail,
            ..GitlabStatus::of(state, &saved)
        };
        let token = match saved.method {
            GitlabMethod::Glab => {
                // Asked afresh: the user may have signed out or switched account.
                self.forget();
                match self.glab_token(&saved.host) {
                    Ok(token) => token,
                    Err(NoToken::Install) => {
                        return failed(GitlabState::Expired, Some(GitlabNeeds::Install), None)
                    }
                    Err(NoToken::Login) => {
                        return failed(GitlabState::Expired, Some(GitlabNeeds::Login), None)
                    }
                    Err(NoToken::Other(why)) => {
                        return failed(GitlabState::Unreachable, None, Some(why))
                    }
                }
            }
            GitlabMethod::Token => match self.secrets.get(&account_key(&saved.host)) {
                Ok(Some(value)) => Token {
                    value,
                    oauth: false,
                },
                Ok(None) => {
                    let why = "The token is gone from the Keychain.".to_string();
                    return failed(GitlabState::Expired, None, Some(why));
                }
                // A locked Keychain is not a lost sign-in.
                Err(e) => return failed(GitlabState::Unreachable, None, Some(e.to_string())),
            },
        };
        let client = self.new_client(&saved.host, &saved.login, token.value);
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
                connected(&now, account)
            }
            Err(failure) => match failure.status {
                Some(401 | 403) => failed(GitlabState::Expired, None, None),
                _ => failed(
                    GitlabState::Unreachable,
                    None,
                    Some(failure.error.to_string()),
                ),
            },
        }
    }

    /// Connects `host` with a pasted token, or else with `glab`'s sign-in there. When `glab` isn't
    /// ready the answer says what it needs.
    pub fn connect(&self, host: &str, token: Option<&str>) -> AppResult<GitlabStatus> {
        let host = parse_host(host)?;
        let needs = |needs| GitlabStatus {
            method: Some(GitlabMethod::Glab),
            needs: Some(needs),
            ..GitlabStatus::new(GitlabState::Disconnected, &host)
        };
        let (token, method) = match token {
            Some(pasted) => {
                let value = pasted.trim().to_string();
                if !check_key(&value) {
                    return Err(AppError::InvalidInput("That isn't a GitLab token".into()));
                }
                (
                    Token {
                        value,
                        oauth: false,
                    },
                    GitlabMethod::Token,
                )
            }
            None => {
                self.forget();
                match self.glab_token(&host) {
                    Ok(token) => (token, GitlabMethod::Glab),
                    Err(NoToken::Install) => return Ok(needs(GitlabNeeds::Install)),
                    Err(NoToken::Login) => return Ok(needs(GitlabNeeds::Login)),
                    Err(NoToken::Other(why)) => return Err(AppError::Network(why)),
                }
            }
        };

        let client = self.new_client(&host, "", token.value.clone());
        let account = match client.account(token.oauth) {
            Ok(account) => account,
            Err(failure) => {
                return match failure.status {
                    Some(401) if method == GitlabMethod::Glab => Ok(needs(GitlabNeeds::Login)),
                    Some(401) => Err(AppError::InvalidInput("GitLab refused that token".into())),
                    Some(403) => Err(needs_api_scope()),
                    Some(404) => Err(not_gitlab(&host)),
                    Some(300..=399) => Err(match failure.location.as_deref() {
                        Some(to) => AppError::Network(format!("{host} sends you to {to}")),
                        None => not_gitlab(&host),
                    }),
                    _ => Err(failure.error),
                }
            }
        };
        let scopes = &account.scopes;
        if !scopes.is_empty() && scopes.iter().all(|s| NO_API_SCOPES.contains(&s.as_str())) {
            return Err(needs_api_scope());
        }

        if method == GitlabMethod::Token {
            self.secrets.set(&account_key(&host), &token.value)?;
        }
        let saved = Saved {
            host,
            login: account.login.clone(),
            name: account.name.clone(),
            method,
        };
        let mut current = self.saved.lock().map_err(AppError::internal)?;
        self.write(&saved)?;
        let before = current.replace(saved.clone());
        // The token of the connection this one replaces.
        if let Some(old) = before.filter(|old| {
            old.method == GitlabMethod::Token
                && (old.host != saved.host || method != GitlabMethod::Token)
        }) {
            if let Err(e) = self.secrets.delete(&account_key(&old.host)) {
                log::warn!("couldn't delete the old GitLab token: {e}");
            }
        }
        Ok(connected(&saved, account))
    }

    /// Forgets the connection and a pasted token. `glab` stays signed in.
    pub fn disconnect(&self) -> AppResult<GitlabStatus> {
        let mut current = self.saved.lock().map_err(AppError::internal)?;
        let host = match current.as_ref() {
            Some(saved) => {
                if saved.method == GitlabMethod::Token {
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
        self.forget();
        Ok(GitlabStatus::new(GitlabState::Disconnected, &host))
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
        if let Err(e) = self.write(&to) {
            log::warn!("couldn't save gitlab.json: {e}");
        }
        *current = Some(to);
    }

    fn write(&self, saved: &Saved) -> AppResult<()> {
        if let Some(dir) = self.file.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = self.file.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(saved)?)?;
        fs::rename(&tmp, &self.file)?;
        Ok(())
    }

    fn new_client(&self, host: &str, login: &str, token: String) -> Client {
        Client {
            http: self.http.clone(),
            base: format!("https://{host}"),
            host: host.to_string(),
            login: login.to_string(),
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

/// The page where a personal access token with the `api` scope is made.
pub fn token_page(host: &str) -> AppResult<String> {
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

fn connected(saved: &Saved, account: Account) -> GitlabStatus {
    GitlabStatus {
        can_write: account.can_write,
        expires_at: account.expires_at,
        ..GitlabStatus::of(GitlabState::Connected, saved)
    }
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

fn agent() -> ureq::Agent {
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
#[allow(dead_code)] // For merge requests.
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
    #[allow(dead_code)] // For merge requests.
    Post,
    #[allow(dead_code)] // For merge requests.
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
    login: String,
    token: String,
}

impl Client {
    #[allow(dead_code)] // For merge requests.
    pub fn host(&self) -> &str {
        &self.host
    }

    /// The username signed in.
    #[allow(dead_code)] // For merge requests.
    pub fn login(&self) -> &str {
        &self.login
    }

    /// `path` is under `/api/v4` and starts with `/`; put names in it through `encode`.
    pub fn get(&self, path: &str, query: &[(&str, &str)]) -> AppResult<Value> {
        Ok(self.send(Method::Get, path, query, None)?.body)
    }

    /// Every item of a list, up to 1000.
    #[allow(dead_code)] // For merge requests.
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

    #[allow(dead_code)] // For merge requests.
    pub fn post(&self, path: &str, body: &Value) -> AppResult<Value> {
        Ok(self.send(Method::Post, path, &[], Some(body))?.body)
    }

    #[allow(dead_code)] // For merge requests.
    pub fn put(&self, path: &str, body: &Value) -> AppResult<Value> {
        Ok(self.send(Method::Put, path, &[], Some(body))?.body)
    }

    /// The `data` of a GraphQL query.
    #[allow(dead_code)] // For merge requests.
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
