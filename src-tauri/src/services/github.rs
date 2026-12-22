//! GitHub sign-in with the OAuth Device Flow: no redirect and no client secret.
//! Its token lives in the macOS Keychain. Without a client ID, `github_cli` gives the token
//! instead and the Keychain is never opened. Plain Rust, no Tauri types.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::services::github_cli;

const KEYCHAIN_SERVICE: &str = "dev.oscarperez.tinycoder";
const KEYCHAIN_USER: &str = "github";
const DEVICE_CODE_URL: &str = "https://github.com/login/device/code";
const TOKEN_URL: &str = "https://github.com/login/oauth/access_token";
const USER_URL: &str = "https://api.github.com/user";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
/// How often a waiting poll checks whether it was cancelled.
const TICK: Duration = Duration::from_millis(250);

/// The OAuth App's client ID: set at runtime or baked in at build time through
/// `TINY_CODER_GITHUB_CLIENT_ID`. Without it, sign-in goes through `services::github_cli`.
pub fn client_id() -> Option<String> {
    std::env::var("TINY_CODER_GITHUB_CLIENT_ID")
        .ok()
        .or_else(|| option_env!("TINY_CODER_GITHUB_CLIENT_ID").map(String::from))
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
}

/// What the user needs to authorize: the code to type and when it stops working.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceFlowInfo {
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum WaitOutcome {
    Authorized { token: String, login: String },
    Denied,
    Expired,
    Cancelled,
}

struct ActiveFlow {
    id: u64,
    device_code: String,
    verification_uri: String,
    interval: u64,
    expires_in: u64,
}

/// One device flow at a time. Starting or cancelling invalidates a waiting poll.
#[derive(Default)]
pub struct GithubAuth {
    current: Mutex<Option<ActiveFlow>>,
    seq: AtomicU64,
}

enum Poll {
    Pending,
    SlowDown,
    Token(String),
    Denied,
    Expired,
}

impl GithubAuth {
    pub fn start(&self, client_id: &str) -> AppResult<DeviceFlowInfo> {
        // `repo` is what changing pull requests and rerunning checks takes.
        let v = post_form(
            DEVICE_CODE_URL,
            &[("client_id", client_id), ("scope", "read:user repo")],
        )?;
        let text = |key: &str| v[key].as_str().map(String::from);
        let (Some(device_code), Some(user_code), Some(verification_uri)) = (
            text("device_code"),
            text("user_code"),
            text("verification_uri"),
        ) else {
            return Err(AppError::Network(
                v["error_description"]
                    .as_str()
                    .unwrap_or("GitHub didn't return a sign-in code")
                    .to_string(),
            ));
        };
        let flow = ActiveFlow {
            id: self.seq.fetch_add(1, Ordering::SeqCst) + 1,
            device_code,
            verification_uri: verification_uri.clone(),
            interval: v["interval"].as_u64().unwrap_or(5).max(1),
            expires_in: v["expires_in"].as_u64().unwrap_or(900),
        };
        let info = DeviceFlowInfo {
            user_code,
            verification_uri,
            expires_in: flow.expires_in,
        };
        *self.lock()? = Some(flow);
        Ok(info)
    }

    /// The page where the user types the code. Stored here so the webview never supplies a URL.
    pub fn verification_uri(&self) -> AppResult<String> {
        self.lock()?
            .as_ref()
            .map(|f| f.verification_uri.clone())
            .ok_or_else(|| AppError::NotFound("No sign-in in progress".into()))
    }

    pub fn cancel(&self) {
        if let Ok(mut current) = self.lock() {
            *current = None;
        }
    }

    /// Blocks until the user authorizes, denies, the code expires or the flow is cancelled.
    pub fn wait(&self, client_id: &str) -> AppResult<WaitOutcome> {
        let (id, device_code, mut interval, expires_in) = {
            let current = self.lock()?;
            let flow = current
                .as_ref()
                .ok_or_else(|| AppError::NotFound("No sign-in in progress".into()))?;
            (flow.id, flow.device_code.clone(), flow.interval, flow.expires_in)
        };
        let is_current = || self.lock().map(|c| c.as_ref().map(|f| f.id) == Some(id)).unwrap_or(false);
        let deadline = Instant::now() + Duration::from_secs(expires_in);

        loop {
            let next_poll = Instant::now() + Duration::from_secs(interval);
            while Instant::now() < next_poll {
                if !is_current() {
                    return Ok(WaitOutcome::Cancelled);
                }
                thread::sleep(TICK);
            }
            if Instant::now() >= deadline {
                return Ok(WaitOutcome::Expired);
            }
            match poll_once(client_id, &device_code)? {
                Poll::Pending => {}
                Poll::SlowDown => interval += 5,
                Poll::Denied => return Ok(WaitOutcome::Denied),
                Poll::Expired => return Ok(WaitOutcome::Expired),
                Poll::Token(token) => {
                    if !is_current() {
                        return Ok(WaitOutcome::Cancelled);
                    }
                    self.cancel();
                    let login = fetch_login(&token)?;
                    return Ok(WaitOutcome::Authorized { token, login });
                }
            }
        }
    }

    fn lock(&self) -> AppResult<std::sync::MutexGuard<'_, Option<ActiveFlow>>> {
        self.current
            .lock()
            .map_err(|_| AppError::internal("github flow state poisoned"))
    }
}

fn poll_once(client_id: &str, device_code: &str) -> AppResult<Poll> {
    let v = post_form(
        TOKEN_URL,
        &[
            ("client_id", client_id),
            ("device_code", device_code),
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ],
    )?;
    if let Some(token) = v["access_token"].as_str() {
        return Ok(Poll::Token(token.to_string()));
    }
    match v["error"].as_str() {
        Some("authorization_pending") => Ok(Poll::Pending),
        Some("slow_down") => Ok(Poll::SlowDown),
        Some("access_denied") => Ok(Poll::Denied),
        Some("expired_token") => Ok(Poll::Expired),
        other => Err(AppError::Network(
            v["error_description"]
                .as_str()
                .or(other)
                .unwrap_or("GitHub sign-in failed")
                .to_string(),
        )),
    }
}

/// The username `token` belongs to, which also proves GitHub still takes it.
pub fn fetch_login(token: &str) -> AppResult<String> {
    let mut resp = http()
        .get(USER_URL)
        .header("Authorization", &format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "tiny-coder")
        .call()
        .map_err(|e| match e {
            ureq::Error::StatusCode(401) => {
                AppError::Network("GitHub refused this sign-in. Sign in again.".into())
            }
            e => network_error(e),
        })?;
    let v: serde_json::Value = resp.body_mut().read_json().map_err(network_error)?;
    v["login"]
        .as_str()
        .map(String::from)
        .ok_or_else(|| AppError::Network("GitHub didn't return your username".into()))
}

fn http() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(REQUEST_TIMEOUT))
        .build()
        .into()
}

fn post_form(url: &str, form: &[(&str, &str)]) -> AppResult<serde_json::Value> {
    let mut resp = http()
        .post(url)
        .header("Accept", "application/json")
        .header("User-Agent", "tiny-coder")
        .send_form(form.iter().copied())
        .map_err(network_error)?;
    resp.body_mut().read_json().map_err(network_error)
}

fn network_error(e: ureq::Error) -> AppError {
    log::warn!("github request failed: {e}");
    AppError::Network("Can't reach GitHub. Check your connection and try again.".into())
}

fn entry() -> AppResult<keyring::Entry> {
    keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER).map_err(AppError::internal)
}

pub fn store_token(token: &str) -> AppResult<()> {
    entry()?.set_password(token).map_err(AppError::internal)
}

/// The GitHub token, `None` when signed out or it can't be read. A build that signs in through
/// `gh` never opens the Keychain, which would ask for the user's password.
pub fn read_token() -> Option<String> {
    if client_id().is_none() {
        return github_cli::session_token();
    }
    entry().ok()?.get_password().ok()
}

pub fn sign_out() -> AppResult<()> {
    if client_id().is_none() {
        github_cli::disconnect();
        return Ok(());
    }
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(AppError::internal(e)),
    }
}
