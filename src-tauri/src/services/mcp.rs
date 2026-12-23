//! The MCP servers the user connected for the agents: four the app knows and the user's own.
//! `mcp.json` says which, never a key: those are in the Keychain. Plain Rust, no Tauri types.

use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::json;
use url::{Host, Url};

use crate::error::{AppError, AppResult};
use crate::models::{McpServer, McpServers, McpSignIn};
use crate::services::connector::{write_json, ConnectionState};
use crate::services::custom_actions::clean_title;
use crate::services::gitlab::agent;
use crate::services::secrets::{check_key, Secrets};

const MAX_URL_LEN: usize = 2000;

/// A server the app knows.
struct Builtin {
    id: &'static str,
    name: &'static str,
    url: &'static str,
    sign_in: McpSignIn,
}

/// In the order the app lists them.
static BUILTINS: [Builtin; 4] = [
    Builtin {
        id: "github",
        name: "GitHub",
        url: "https://api.githubcopilot.com/mcp/",
        sign_in: McpSignIn::Key,
    },
    Builtin {
        id: "linear",
        name: "Linear",
        url: "https://mcp.linear.app/mcp",
        sign_in: McpSignIn::Key,
    },
    Builtin {
        id: "gmail",
        name: "Gmail",
        url: "https://gmailmcp.googleapis.com/mcp/v1",
        sign_in: McpSignIn::Google,
    },
    Builtin {
        id: "calendar",
        name: "Google Calendar",
        url: "https://calendarmcp.googleapis.com/mcp/v1",
        sign_in: McpSignIn::Google,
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

pub struct Mcp {
    file: PathBuf,
    saved: Mutex<Saved>,
    secrets: Arc<dyn Secrets>,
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
            http: agent(),
        }
    }

    /// Every server as last known. It asks nobody.
    pub fn list(&self) -> McpServers {
        McpServers {
            servers: self.lock().servers(),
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
            McpSignIn::Google => None,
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

    /// Forgets a server and its key. One of the user's leaves the list.
    pub fn remove(&self, id: &str) -> AppResult<()> {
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
