//! The MCP servers the user connected for the agents: four the app knows and the user's own.
//! `mcp.json` says which, never a key: those are in the Keychain. Plain Rust, no Tauri types.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::json;
use url::{Host, Url};

use crate::error::{AppError, AppResult};
use crate::models::{McpServer, McpServers, McpSignIn, McpSignInResult, Provider};
use crate::services::connector::{write_json, ConnectionState};
use crate::services::custom_actions::clean_title;
use crate::services::device_flow::{NoSession, Session};
use crate::services::gitlab::agent;
use crate::services::google_oauth::{self, Client, Outcome};
use crate::services::provider::{LoginOutcome, McpTarget, SignIn};
use crate::services::secrets::{check_key, Secrets, SECURITY, SERVICE};
use crate::services::skills::mentioned;

const MAX_URL_LEN: usize = 2000;
/// The Keychain's name for the secret of the user's OAuth client.
const GOOGLE_SECRET: &str = "mcp-google-client";

/// How long a sign-in with Google still has to last when a turn starts, in seconds: it lasts an
/// hour, and nobody renews it while the turn runs.
const TURN_MARGIN: u64 = 45 * 60;

/// What Google's guides ask for each server.
const GMAIL_SCOPES: &[&str] = &[
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/gmail.compose",
    "https://www.googleapis.com/auth/gmail.modify",
];
const CALENDAR_SCOPES: &[&str] = &[
    "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
    "https://www.googleapis.com/auth/calendar.events.freebusy",
    "https://www.googleapis.com/auth/calendar.events.readonly",
    "https://www.googleapis.com/auth/calendar.events",
];

/// A server the app knows.
struct Builtin {
    id: &'static str,
    name: &'static str,
    url: &'static str,
    sign_in: McpSignIn,
    /// What Google's sign-in asks for.
    scopes: &'static [&'static str],
}

/// In the order the app lists them.
static BUILTINS: [Builtin; 4] = [
    Builtin {
        id: "github",
        name: "GitHub",
        url: "https://api.githubcopilot.com/mcp/",
        sign_in: McpSignIn::Key,
        scopes: &[],
    },
    Builtin {
        id: "linear",
        name: "Linear",
        url: "https://mcp.linear.app/mcp",
        sign_in: McpSignIn::Key,
        scopes: &[],
    },
    Builtin {
        id: "gmail",
        name: "Gmail",
        url: "https://gmailmcp.googleapis.com/mcp/v1",
        sign_in: McpSignIn::Google,
        scopes: GMAIL_SCOPES,
    },
    Builtin {
        id: "calendar",
        name: "Google Calendar",
        url: "https://calendarmcp.googleapis.com/mcp/v1",
        sign_in: McpSignIn::Google,
        scopes: CALENDAR_SCOPES,
    },
];

/// A server the user added.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Custom {
    /// What is typed after `@`. It never changes.
    id: String,
    title: String,
    url: String,
    /// Whether it has a key in the Keychain.
    has_key: bool,
}

/// What `mcp.json` keeps.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Saved {
    /// The ids of the built-in ones that are connected.
    connected: Vec<String>,
    custom: Vec<Custom>,
    /// The ids of those whose key was refused the last time.
    expired: Vec<String>,
    /// The user's OAuth client for Google's servers. Its secret is in the Keychain.
    google_client: Option<String>,
}

impl Saved {
    fn servers(&self) -> Vec<McpServer> {
        let state = |id: &str, connected: bool| match connected {
            false => ConnectionState::Disconnected,
            true if self.expired.iter().any(|it| it == id) => ConnectionState::Expired,
            true => ConnectionState::Connected,
        };
        let builtin = BUILTINS.iter().map(|it| McpServer {
            id: it.id.into(),
            name: it.name.into(),
            url: it.url.into(),
            sign_in: it.sign_in,
            custom: false,
            state: state(it.id, self.connected.iter().any(|id| id == it.id)),
            detail: None,
        });
        let custom = self.custom.iter().map(|it| McpServer {
            id: it.id.clone(),
            name: it.title.clone(),
            url: it.url.clone(),
            sign_in: match it.has_key {
                true => McpSignIn::Key,
                false => McpSignIn::None,
            },
            custom: true,
            state: state(&it.id, true),
            detail: None,
        });
        builtin.chain(custom).collect()
    }

    fn server(&self, id: &str) -> AppResult<McpServer> {
        let found = self.servers().into_iter().find(|it| it.id == id);
        found.ok_or_else(|| AppError::NotFound("That server no longer exists".into()))
    }

    fn set_expired(&mut self, id: &str, expired: bool) {
        self.expired.retain(|it| it != id);
        if expired {
            self.expired.push(id.to_string());
        }
    }

    /// Notes that a sign-in of `id` works.
    fn connect(&mut self, id: &str) {
        let custom = self.custom.iter().any(|it| it.id == id);
        if !custom && !self.connected.iter().any(|it| it == id) {
            self.connected.push(id.to_string());
        }
        self.set_expired(id, false);
    }

    /// An id for a new server, made of its title and unlike every other.
    fn new_id(&self, title: &str) -> String {
        let base = slug(title);
        let taken = |id: &str| {
            BUILTINS.iter().any(|it| it.id == id) || self.custom.iter().any(|it| it.id == id)
        };
        (1..)
            .map(|n| match n {
                1 => base.clone(),
                n => format!("{base}-{n}"),
            })
            .find(|id| !taken(id))
            .unwrap_or(base)
    }
}

/// Why a server can't be used now.
enum Refusal {
    /// It doesn't take the key.
    Key,
    Other(String),
}

impl From<NoSession> for Refusal {
    fn from(why: NoSession) -> Self {
        match why {
            NoSession::Expired => Refusal::Key,
            NoSession::Unreachable(why) => Refusal::Other(why),
        }
    }
}

pub struct Mcp {
    file: PathBuf,
    saved: Mutex<Saved>,
    secrets: Arc<dyn Secrets>,
    /// Held while one of Google's sign-ins is saved, renewed or deleted, so none comes back.
    google: Mutex<()>,
    sign_in: SignIn,
    http: ureq::Agent,
}

impl Mcp {
    pub fn load(file: PathBuf, secrets: Arc<dyn Secrets>) -> Self {
        let saved = match fs::read_to_string(&file) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|e| {
                log::error!("mcp.json is corrupt, starting over: {e}");
                Saved::default()
            }),
            Err(_) => Saved::default(),
        };
        Self {
            file,
            saved: Mutex::new(saved),
            secrets,
            google: Mutex::new(()),
            sign_in: SignIn::default(),
            http: agent(),
        }
    }

    /// Every server as last known. It asks nobody.
    pub fn list(&self) -> McpServers {
        let saved = self.lock();
        McpServers {
            servers: saved.servers(),
            google_client: saved.google_client.is_some(),
        }
    }

    /// Connects a server with a key, if it takes it: a built-in one, or one of the user's again.
    pub fn connect_key(&self, id: &str, key: &str) -> AppResult<McpServer> {
        let server = self.lock().server(id)?;
        if server.sign_in != McpSignIn::Key {
            return Err(invalid("This server doesn't take a key"));
        }
        let key = clean_key(key)?;
        self.try_out(&server, Some(key))?;
        self.secrets.set(&account(id), key)?;
        self.update(|saved| saved.connect(id))?;
        self.lock().server(id)
    }

    /// Adds a server of the user's, if it answers. Some take no key.
    pub fn add(&self, title: &str, url: &str, key: &str) -> AppResult<McpServer> {
        let title = clean_title(title)?;
        let url = clean_url(url)?;
        let key = match key.trim() {
            "" => None,
            key => Some(clean_key(key)?),
        };
        let mut server = McpServer {
            id: String::new(),
            name: title.clone(),
            url: url.clone(),
            sign_in: McpSignIn::None,
            custom: true,
            state: ConnectionState::Connected,
            detail: None,
        };
        self.try_out(&server, key)?;
        let id = self.lock().new_id(&title);
        if let Some(key) = key {
            self.secrets.set(&account(&id), key)?;
            server.sign_in = McpSignIn::Key;
        }
        server.id.clone_from(&id);
        self.update(|saved| {
            saved.custom.push(Custom {
                id: id.clone(),
                title,
                url,
                has_key: key.is_some(),
            });
            saved.connect(&id);
        })?;
        Ok(server)
    }

    /// Connects one of Google's servers through the browser, which `open` opens, and blocks until
    /// that ends. `client` is the user's OAuth client, `None` for the one given before.
    pub fn connect_google(
        &self,
        id: &str,
        client: Option<Client>,
        open: impl FnOnce(&str) -> AppResult<()>,
    ) -> AppResult<McpSignInResult> {
        let scopes = BUILTINS.iter().find(|it| it.id == id).map(|it| it.scopes);
        let scopes = scopes
            .filter(|scopes| !scopes.is_empty())
            .ok_or_else(|| invalid("This server doesn't sign in with Google"))?;
        let client = match client {
            Some(client) => clean_client(client)?,
            None => self
                .google_client()?
                .ok_or_else(|| invalid("Enter the Client ID and Client secret"))?,
        };
        let outcome = self.sign_in.run(|cancel| {
            match google_oauth::sign_in(&self.http, &client, scopes, cancel, open)? {
                Outcome::Ended(outcome) => Ok(outcome),
                Outcome::SignedIn(_) if cancel.load(Ordering::SeqCst) => {
                    Ok(LoginOutcome::Cancelled)
                }
                Outcome::SignedIn(session) => {
                    let _google = self.lock_google();
                    self.secrets.set(GOOGLE_SECRET, &client.secret)?;
                    self.secrets.set(&account(id), &session.keep())?;
                    self.update(|saved| {
                        saved.google_client = Some(client.id.clone());
                        saved.connect(id);
                    })?;
                    Ok(LoginOutcome::Connected)
                }
            }
        })?;
        Ok(McpSignInResult {
            outcome,
            server: self.lock().server(id)?,
        })
    }

    /// Stops waiting for the browser.
    pub fn cancel_google(&self) {
        self.sign_in.cancel();
    }

    /// The OAuth client the user gave, if its secret is still there.
    fn google_client(&self) -> AppResult<Option<Client>> {
        let Some(id) = self.lock().google_client.clone() else {
            return Ok(None);
        };
        let secret = self.secrets.get(GOOGLE_SECRET)?;
        Ok(secret.map(|secret| Client { id, secret }))
    }

    /// Renews the sign-in of one of Google's servers unless it still lasts `seconds`.
    fn renew(&self, id: &str, seconds: u64) -> Result<(), NoSession> {
        let locked = |e: AppError| NoSession::Unreachable(e.to_string());
        let _google = self.lock_google();
        let kept = self.secrets.get(&account(id)).map_err(locked)?;
        let session = kept.as_deref().and_then(Session::parse);
        let session = session.ok_or(NoSession::Expired)?;
        if session.lasts(seconds) {
            return Ok(());
        }
        let client = self.google_client().map_err(locked)?;
        let client = client.ok_or(NoSession::Expired)?;
        let session = google_oauth::refresh(&self.http, &client, &session)?;
        self.secrets
            .set(&account(id), &session.keep())
            .map_err(locked)
    }

    fn lock_google(&self) -> MutexGuard<'_, ()> {
        // It guards nothing a panic could leave half done.
        self.google.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Asks a connected server whether it still takes its key.
    pub fn check(&self, id: &str) -> AppResult<McpServer> {
        let server = self.lock().server(id)?;
        if server.state == ConnectionState::Disconnected {
            return Ok(server);
        }
        let refusal = match server.sign_in {
            McpSignIn::None => self.initialize(&server.url, None).err(),
            McpSignIn::Key => match self.secrets.get(&account(id))? {
                Some(key) => self.initialize(&server.url, Some(&key)).err(),
                None => Some(Refusal::Key),
            },
            // Google says hello to any key, so only a new one tells. None lasts this long.
            McpSignIn::Google => self.renew(id, u64::from(u32::MAX)).err().map(Refusal::from),
        };
        if let Some(Refusal::Other(why)) = refusal {
            return Ok(McpServer {
                state: ConnectionState::Unreachable,
                detail: Some(why),
                ..server
            });
        }
        self.update(|saved| saved.set_expired(id, refusal.is_some()))?;
        self.lock().server(id)
    }

    /// The connected servers that any of a thread's messages names with `@`, by id. Its agent gets
    /// no other: what it reads must not reach the user's mail when they never spoke of it.
    pub fn named<'a>(&self, texts: impl IntoIterator<Item = &'a str>) -> Vec<String> {
        let servers = self.lock().servers();
        let ids: Vec<&str> = servers
            .iter()
            .filter(|it| it.state != ConnectionState::Disconnected)
            .map(|it| it.id.as_str())
            .collect();
        let mut named: Vec<String> = Vec::new();
        for id in texts
            .into_iter()
            .flat_map(|text| mentioned(text, '@', &ids))
        {
            if !named.iter().any(|it| it == id) {
                named.push(id.to_string());
            }
        }
        named
    }

    /// The first of all the servers, connected or not, that `text` names with `@`.
    pub fn mentions(&self, text: &str) -> Option<String> {
        let servers = self.lock().servers();
        let ids: Vec<&str> = servers.iter().map(|it| it.id.as_str()).collect();
        mentioned(text, '@', &ids)
            .first()
            .map(|id| id.to_string())
    }

    /// What a turn needs to use the servers `ids`. One that can't be used is left out: it must not
    /// stop the turn. It may ask Google for new keys, so it blocks.
    pub fn targets(&self, ids: &[String]) -> Vec<McpTarget> {
        let servers = self.lock().servers();
        let named = servers.into_iter().filter(|it| ids.contains(&it.id));
        named
            .filter(|server| server.state == ConnectionState::Connected && self.is_ready(server))
            .map(|server| McpTarget {
                name: target_name(&server.id),
                headers: headers_command(&server.id, server.sign_in),
                url: server.url,
            })
            .collect()
    }

    fn is_ready(&self, server: &McpServer) -> bool {
        if server.sign_in != McpSignIn::Google {
            return true;
        }
        match self.renew(&server.id, TURN_MARGIN) {
            Ok(()) => true,
            Err(NoSession::Expired) => {
                if let Err(e) = self.update(|saved| saved.set_expired(&server.id, true)) {
                    log::warn!("couldn't save mcp.json: {e}");
                }
                false
            }
            // What is left of the old one may be enough.
            Err(NoSession::Unreachable(_)) => true,
        }
    }

    /// Forgets a server and its key. One of the user's leaves the list.
    pub fn remove(&self, id: &str) -> AppResult<()> {
        let _google = self.lock_google();
        self.secrets.delete(&account(id))?;
        self.update(|saved| {
            saved.connected.retain(|it| it != id);
            saved.custom.retain(|it| it.id != id);
            saved.set_expired(id, false);
        })
    }

    /// `initialize`, for a key the user just typed.
    fn try_out(&self, server: &McpServer, key: Option<&str>) -> AppResult<()> {
        self.initialize(&server.url, key).map_err(|e| match e {
            Refusal::Key if key.is_none() => invalid("This server needs an API key"),
            Refusal::Key => AppError::InvalidInput(format!("{} didn't take that key", server.name)),
            Refusal::Other(why) => AppError::Network(why),
        })
    }

    /// Says hello to the server at `url`, which is what tells whether it takes the key.
    fn initialize(&self, url: &str, key: Option<&str>) -> Result<(), Refusal> {
        let hello = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": "tiny-coder", "version": env!("CARGO_PKG_VERSION")},
            },
        });
        let mut request = self
            .http
            .post(url)
            .header("Accept", "application/json, text/event-stream")
            .header("User-Agent", "tiny-coder");
        if let Some(key) = key {
            request = request.header("Authorization", format!("Bearer {key}"));
        }
        let response = request.send_json(&hello).map_err(|e| {
            log::warn!("an MCP server didn't answer: {e}");
            Refusal::Other("Can't reach it. Check the address and your connection.".into())
        })?;
        let header = |name: &str| {
            let value = response.headers().get(name);
            value.and_then(|it| it.to_str().ok()).unwrap_or_default()
        };
        let kind = header("content-type");
        let speaks_mcp =
            kind.starts_with("application/json") || kind.starts_with("text/event-stream");
        match response.status().as_u16() {
            200..=299 if speaks_mcp => Ok(()),
            200..=299 => Err(Refusal::Other(
                "There is no MCP server at that address.".into(),
            )),
            401 => Err(Refusal::Key),
            400..=499 if header("www-authenticate").contains("invalid_token") => Err(Refusal::Key),
            status => Err(Refusal::Other(format!(
                "It answered with an error ({status})."
            ))),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Saved> {
        // It is only replaced whole, so a poisoned lock still holds a good one.
        self.saved.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn update(&self, change: impl FnOnce(&mut Saved)) -> AppResult<()> {
        let mut saved = self.lock();
        let mut next = saved.clone();
        change(&mut next);
        write_json(&self.file, &next)?;
        *saved = next;
        Ok(())
    }
}

/// Whether the provider's CLI can be given servers for one turn. Cursor's reads them from files
/// only, and below Full access it is not let use any.
pub fn supported(provider: Provider) -> bool {
    match provider {
        Provider::Claude | Provider::OpenAi => true,
        Provider::Cursor => false,
    }
}

/// What a prompt says of the servers its message names. A mention is not an order to use them.
pub fn prompt_suffix(text: &str, named: &[String], targets: &[McpTarget]) -> String {
    let named: Vec<&str> = named.iter().map(String::as_str).collect();
    let lines: Vec<String> = mentioned(text, '@', &named)
        .into_iter()
        .map(|id| {
            let name = target_name(id);
            match targets.iter().any(|target| target.name == name) {
                true => format!("- @{id}: its tools start with `{}`.", tool_prefix(id)),
                false => format!("- @{id}: it can't be used in this turn."),
            }
        })
        .collect();
    if lines.is_empty() {
        return String::new();
    }
    format!(
        "\n\nThe message names these MCP servers, which the user connected in the app. The message \
         decides what to do with them. If it needs one whose tools you don't have, say so and that \
         Settings > MCP servers tells why, instead of working around it.\n{}",
        lines.join("\n")
    )
}

/// What the tools of a server start with in a turn that has it.
pub fn tool_prefix(id: &str) -> String {
    format!("mcp__{}__", target_name(id))
}

/// A server's name for the CLIs. Theirs and the user's own can't clash with it.
pub fn target_name(id: &str) -> String {
    format!("tiny_{}", id.replace('-', "_"))
}

/// The command that prints a server's headers, reading its key from the Keychain when it is run.
/// An id has only letters, digits and dashes, so nothing in it needs quoting.
fn headers_command(id: &str, sign_in: McpSignIn) -> Option<String> {
    let key = match sign_in {
        McpSignIn::None => return None,
        McpSignIn::Key => "$key",
        // The access token is the first part of what is kept (`Session::keep`).
        McpSignIn::Google => "${key%%:*}",
    };
    let account = account(id);
    Some(format!(
        "key=\"$({SECURITY} find-generic-password -s {SERVICE} -a {account} -w)\"; \
         printf '{{\"Authorization\":\"Bearer %s\"}}' \"{key}\""
    ))
}

/// The Keychain's name for a server's key.
fn account(id: &str) -> String {
    format!("mcp:{id}")
}

fn invalid(message: &str) -> AppError {
    AppError::InvalidInput(message.into())
}

fn clean_key(key: &str) -> AppResult<&str> {
    let key = key.trim();
    match key {
        "" => Err(invalid("Enter the API key")),
        key if check_key(key) => Ok(key),
        _ => Err(invalid("That isn't a valid key")),
    }
}

fn clean_client(client: Client) -> AppResult<Client> {
    let (id, secret) = (client.id.trim(), client.secret.trim());
    if !check_key(id) || !id.ends_with(".apps.googleusercontent.com") {
        return Err(invalid("The Client ID ends in .apps.googleusercontent.com"));
    }
    if !check_key(secret) {
        return Err(invalid("That isn't a valid Client secret"));
    }
    Ok(Client {
        id: id.into(),
        secret: secret.into(),
    })
}

/// An https address, or an http one of this Mac: a key must not travel in the clear.
fn clean_url(url: &str) -> AppResult<String> {
    let not_one = || invalid("Enter an address that starts with https://");
    let url = Url::parse(url.trim()).map_err(|_| not_one())?;
    let here = match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => return Err(not_one()),
    };
    match url.scheme() {
        "https" => {}
        "http" if here => {}
        "http" => return Err(invalid("Only a server on this Mac can use http://")),
        _ => return Err(not_one()),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid("Put the key in its own field, not in the URL"));
    }
    if url.as_str().len() > MAX_URL_LEN {
        return Err(invalid("That URL is too long"));
    }
    Ok(url.to_string())
}

/// `Notion docs` as `notion-docs`: lower case letters, digits and single dashes.
fn slug(title: &str) -> String {
    let lower = title.to_lowercase();
    let words = lower.split(|c: char| !c.is_ascii_alphanumeric());
    let slug = words
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    match slug.is_empty() {
        true => "mcp".into(),
        false => slug,
    }
}
