//! The OAuth Device Flow, how a browser sign-in works without a redirect or a client secret. Each
//! forge gives its endpoints. Plain Rust, no Tauri types.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};

/// How often a waiting poll checks whether it was cancelled.
const TICK: Duration = Duration::from_millis(250);
const GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";

/// Where one forge signs in.
pub struct Endpoints {
    /// The forge's name, for errors.
    pub name: &'static str,
    pub device_url: &'static str,
    pub token_url: &'static str,
    pub scope: &'static str,
}

/// The app ID a build signs in with: set at runtime (`name`) or baked in at build time (`built`).
pub fn app_id(name: &str, built: Option<&str>) -> Option<String> {
    std::env::var(name)
        .ok()
        .or_else(|| built.map(String::from))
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

/// What the forge gave once the user agreed. Never log it.
pub struct Grant {
    pub access_token: String,
    pub refresh_token: Option<String>,
    /// Seconds the access token works for, when it stops working at all.
    pub expires_in: Option<u64>,
}

impl Grant {
    pub fn parse(body: &Value) -> Option<Self> {
        Some(Self {
            access_token: body["access_token"].as_str()?.to_string(),
            refresh_token: body["refresh_token"].as_str().map(String::from),
            expires_in: body["expires_in"].as_u64(),
        })
    }
}

/// A browser sign-in whose access token stops working after an hour or two and is renewed with the
/// refresh token. GitLab replaces that one too each time.
#[derive(Clone)]
pub struct Session {
    pub access: String,
    pub refresh: String,
    /// Seconds since 1970.
    pub expires_at: u64,
}

impl Session {
    pub fn of(grant: Grant) -> Option<Self> {
        Some(Self {
            expires_at: now() + grant.expires_in?,
            access: grant.access_token,
            refresh: grant.refresh_token?,
        })
    }

    /// Reads what `keep` writes.
    pub fn parse(kept: &str) -> Option<Self> {
        let mut parts = kept.split(':');
        let session = Self {
            access: parts.next()?.to_string(),
            refresh: parts.next()?.to_string(),
            expires_at: parts.next()?.parse().ok()?,
        };
        parts.next().is_none().then_some(session)
    }

    /// As one Keychain item, so the three are never out of step.
    pub fn keep(&self) -> String {
        format!("{}:{}:{}", self.access, self.refresh, self.expires_at)
    }

    /// Whether the access token still works in `seconds`.
    pub fn lasts(&self, seconds: u64) -> bool {
        now() + seconds < self.expires_at
    }
}

/// Why a browser sign-in gave no token.
pub enum NoSession {
    Expired,
    Unreachable(String),
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

pub enum Outcome {
    /// `flow` tells whether it was cancelled since, until `finish`.
    Authorized {
        grant: Grant,
        flow: u64,
    },
    Denied,
    Expired,
    Cancelled,
}

#[derive(Clone)]
struct Active {
    id: u64,
    endpoints: &'static Endpoints,
    client_id: String,
    http: ureq::Agent,
    device_code: String,
    verification_uri: String,
    interval: u64,
    expires_in: u64,
}

/// One sign-in at a time. Starting or cancelling invalidates a waiting poll.
#[derive(Default)]
pub struct DeviceFlow {
    current: Mutex<Option<Active>>,
    seq: AtomicU64,
}

impl DeviceFlow {
    /// `http` must not follow redirects nor fail on a status.
    pub fn start(
        &self,
        endpoints: &'static Endpoints,
        client_id: String,
        http: ureq::Agent,
    ) -> AppResult<DeviceFlowInfo> {
        let form = [
            ("client_id", client_id.as_str()),
            ("scope", endpoints.scope),
        ];
        let body = post_form(&http, endpoints.name, endpoints.device_url, &form)?;
        let text = |key: &str| body[key].as_str().map(String::from);
        let (Some(device_code), Some(user_code), Some(verification_uri)) = (
            text("device_code"),
            text("user_code"),
            text("verification_uri").filter(|uri| uri.starts_with("https://")),
        ) else {
            return Err(AppError::Network(
                text("error_description")
                    .unwrap_or_else(|| format!("{} didn't return a sign-in code", endpoints.name)),
            ));
        };
        let flow = Active {
            id: self.seq.fetch_add(1, Ordering::SeqCst) + 1,
            endpoints,
            client_id,
            http,
            device_code,
            verification_uri: verification_uri.clone(),
            interval: body["interval"].as_u64().unwrap_or(5).max(1),
            expires_in: body["expires_in"].as_u64().unwrap_or(900),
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
        Ok(self.active()?.verification_uri)
    }

    pub fn cancel(&self) {
        if let Ok(mut current) = self.lock() {
            *current = None;
        }
    }

    pub fn is_current(&self, flow: u64) -> bool {
        self.lock()
            .map(|c| c.as_ref().map(|f| f.id) == Some(flow))
            .unwrap_or(false)
    }

    /// Ends `flow`, unless another one started since.
    pub fn finish(&self, flow: u64) {
        if let Ok(mut current) = self.lock() {
            if current.as_ref().map(|f| f.id) == Some(flow) {
                *current = None;
            }
        }
    }

    /// Blocks until the user authorizes, denies, the code expires or the flow is cancelled.
    pub fn wait(&self) -> AppResult<Outcome> {
        let flow = self.active()?;
        let name = flow.endpoints.name;
        let mut interval = flow.interval;
        let deadline = Instant::now() + Duration::from_secs(flow.expires_in);

        loop {
            let next_poll = Instant::now() + Duration::from_secs(interval);
            while Instant::now() < next_poll {
                if !self.is_current(flow.id) {
                    return Ok(Outcome::Cancelled);
                }
                thread::sleep(TICK);
            }
            if Instant::now() >= deadline {
                return Ok(Outcome::Expired);
            }
            let form = [
                ("client_id", flow.client_id.as_str()),
                ("device_code", flow.device_code.as_str()),
                ("grant_type", GRANT),
            ];
            let body = post_form(&flow.http, name, flow.endpoints.token_url, &form)?;
            if let Some(grant) = Grant::parse(&body) {
                return Ok(if self.is_current(flow.id) {
                    Outcome::Authorized {
                        grant,
                        flow: flow.id,
                    }
                } else {
                    Outcome::Cancelled
                });
            }
            match body["error"].as_str() {
                Some("authorization_pending") => {}
                Some("slow_down") => interval += 5,
                Some("access_denied") => return Ok(Outcome::Denied),
                Some("expired_token") => return Ok(Outcome::Expired),
                other => {
                    return Err(AppError::Network(
                        body["error_description"]
                            .as_str()
                            .or(other)
                            .map_or_else(|| format!("{name} sign-in failed"), String::from),
                    ))
                }
            }
        }
    }

    fn active(&self) -> AppResult<Active> {
        self.lock()?
            .clone()
            .ok_or_else(|| AppError::NotFound("No sign-in in progress".into()))
    }

    fn lock(&self) -> AppResult<MutexGuard<'_, Option<Active>>> {
        self.current
            .lock()
            .map_err(|_| AppError::internal("sign-in state poisoned"))
    }
}

/// Posts a form to an OAuth endpoint. A refusal is in the body, whatever its status.
pub fn post_form(
    http: &ureq::Agent,
    name: &str,
    url: &str,
    form: &[(&str, &str)],
) -> AppResult<Value> {
    let unreachable = |e: ureq::Error| {
        log::warn!("sign-in request failed: {e}");
        AppError::Network(format!(
            "Can't reach {name}. Check your connection and try again."
        ))
    };
    let mut response = http
        .post(url)
        .header("Accept", "application/json")
        .header("User-Agent", "tiny-coder")
        .send_form(form.iter().copied())
        .map_err(unreachable)?;
    response.body_mut().read_json().map_err(unreachable)
}
