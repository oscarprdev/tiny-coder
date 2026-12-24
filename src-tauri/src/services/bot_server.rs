//! The MCP server the app gives a bot's turn: Streamable HTTP on this Mac only, answering in JSON.
//! A token made for the turn says who calls. Plain Rust, no Tauri types.

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, MutexGuard};

use serde_json::{json, Value};
use tiny_http::{Header, Method, Request, Response, Server};

use crate::error::{AppError, AppResult};
use crate::services::provider::{McpTarget, Permission};
use crate::services::workspace::new_id;

/// Its name for the CLIs: the user's own servers are all `tiny_…`, so it never clashes.
const NAME: &str = "tinycoder";
const MAX_BODY: u64 = 1024 * 1024;
/// Requests handled at once, so clients can't pile up threads.
const MAX_AT_ONCE: usize = 16;
const PROTOCOLS: [&str; 3] = ["2025-03-26", "2025-06-18", "2025-11-25"];
const PROTOCOL: &str = "2025-06-18";

/// What the tools do, which only the app knows.
pub trait BotTools: Send + Sync {
    /// The definitions of those the caller is offered.
    fn tools(&self, caller: &Caller) -> Vec<Value>;
    /// Refuses what the caller may not do, listed or not.
    fn call(&self, caller: &Caller, name: &str, args: &Value) -> AppResult<Value>;
}

/// Who a token stands for: a bot, with the values of the turn it was made for.
#[derive(Debug, Clone)]
pub struct Caller {
    pub bot_id: String,
    pub model: String,
    pub effort: String,
    pub permission: Permission,
    /// The orchestrator is waiting for how the turn's work ends.
    pub onward: bool,
}

pub struct BotServer {
    /// Where the token files are written.
    dir: PathBuf,
    tools: Arc<dyn BotTools>,
    callers: Mutex<HashMap<String, Caller>>,
    /// `None` until the first grant, so nobody without bots has an open port.
    port: Mutex<Option<u16>>,
}

/// What one turn is let call. The token is no good once this is dropped.
pub struct Grant {
    server: Arc<BotServer>,
    token: String,
    file: PathBuf,
    url: String,
}

impl Grant {
    pub fn target(&self) -> McpTarget {
        let file = self.file.to_string_lossy();
        McpTarget {
            name: NAME.into(),
            url: self.url.clone(),
            headers: Some(format!("/bin/cat {}", shell_words::quote(&file))),
        }
    }
}

impl Drop for Grant {
    fn drop(&mut self) {
        self.server.callers().remove(&self.token);
        if let Err(e) = fs::remove_file(&self.file) {
            log::warn!("could not remove a bot's token file: {e}");
        }
    }
}

impl BotServer {
    /// Empties `dir`: what is left in it is of turns that are over.
    pub fn new(dir: PathBuf, tools: Arc<dyn BotTools>) -> Self {
        let _ = fs::remove_dir_all(&dir);
        if let Err(e) = fs::DirBuilder::new().mode(0o700).create(&dir) {
            log::error!("bots will have no tools: {e}");
        }
        Self {
            dir,
            tools,
            callers: Mutex::default(),
            port: Mutex::default(),
        }
    }

    fn callers(&self) -> MutexGuard<'_, HashMap<String, Caller>> {
        // A token map has no invariant a panic could break.
        self.callers.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A new token for `caller`, in a file only the user can read.
    pub fn grant(self: &Arc<Self>, caller: Caller) -> AppResult<Grant> {
        let port = self.listen()?;
        let simple = || new_id().replace('-', "");
        let token = format!("{}{}", simple(), simple());
        let file = self.dir.join(new_id());
        let mut out = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&file)?;
        self.callers().insert(token.clone(), caller);
        let grant = Grant {
            server: self.clone(),
            token,
            file,
            url: format!("http://127.0.0.1:{port}/mcp"),
        };
        let headers = json!({"Authorization": format!("Bearer {}", grant.token)});
        out.write_all(headers.to_string().as_bytes())?;
        Ok(grant)
    }

    /// The port, listening from the first call on.
    fn listen(self: &Arc<Self>) -> AppResult<u16> {
        let mut port = self.port.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(port) = *port {
            return Ok(port);
        }
        let server = Server::http("127.0.0.1:0").map_err(AppError::internal)?;
        let bound = server
            .server_addr()
            .to_ip()
            .ok_or_else(|| AppError::internal("the bot tools have no port"))?
            .port();
        let this = self.clone();
        // Dropping a request reads the rest of its body, which a client can stall: refusals
        // happen away from the thread that accepts.
        let (refuse, refused) = mpsc::channel::<Request>();
        std::thread::Builder::new()
            .name("bot-refuse".into())
            .spawn(move || {
                for request in refused {
                    if let Err(e) = request.respond(Response::empty(503)) {
                        log::warn!("could not refuse a bot's tool call: {e}");
                    }
                }
            })?;
        std::thread::Builder::new()
            .name("bot-tools".into())
            .spawn(move || {
                let busy = Arc::new(AtomicUsize::new(0));
                for request in server.incoming_requests() {
                    // Only this thread adds, so the check can't be overtaken.
                    if busy.load(Ordering::SeqCst) >= MAX_AT_ONCE {
                        // The refusing thread lives as long as this one.
                        let _ = refuse.send(request);
                        continue;
                    }
                    let slot = Slot::take(&busy);
                    let this = this.clone();
                    // One each, so a slow tool doesn't hold another bot's.
                    let spawned =
                        std::thread::Builder::new()
                            .name("bot-tool".into())
                            .spawn(move || {
                                let _slot = slot;
                                this.serve(request)
                            });
                    if let Err(e) = spawned {
                        log::error!("could not answer a bot's tool call: {e}");
                    }
                }
            })?;
        *port = Some(bound);
        Ok(bound)
    }

    fn serve(&self, mut request: Request) {
        let (status, body) = self.handle(&mut request);
        let sent = match body {
            Some(body) => {
                let json = Header::from_bytes("Content-Type", "application/json");
                let mut response = Response::from_string(body.to_string()).with_status_code(status);
                if let Ok(json) = json {
                    response.add_header(json);
                }
                request.respond(response)
            }
            None => request.respond(Response::empty(status)),
        };
        if let Err(e) = sent {
            log::warn!("could not answer a bot's tool call: {e}");
        }
    }

    /// The status and body of the answer.
    fn handle(&self, request: &mut Request) -> (u16, Option<Value>) {
        if request.url() != "/mcp" {
            return (404, None);
        }
        let header = |name: &'static str| {
            let found = request.headers().iter().find(|h| h.field.equiv(name));
            found.map(|h| h.value.as_str())
        };
        // Only a web page says where it comes from.
        if header("Origin").is_some() {
            return (403, None);
        }
        let token = header("Authorization").and_then(|value| value.strip_prefix("Bearer "));
        let Some(caller) = token.and_then(|token| self.callers().get(token).cloned()) else {
            return (401, None);
        };
        if *request.method() != Method::Post {
            return (405, None);
        }
        let mut body = Vec::new();
        let read = request
            .as_reader()
            .take(MAX_BODY + 1)
            .read_to_end(&mut body);
        if read.is_err() {
            return (400, None);
        }
        if body.len() as u64 > MAX_BODY {
            return (413, None);
        }
        let Ok(message) = serde_json::from_slice::<Value>(&body) else {
            return (200, Some(failure(Value::Null, -32700, "Parse error")));
        };
        match answer(self.tools.as_ref(), &caller, &message) {
            Some(reply) => (200, Some(reply)),
            None => (202, None),
        }
    }
}

/// One of the `MAX_AT_ONCE`, free again when dropped.
struct Slot(Arc<AtomicUsize>);

impl Slot {
    fn take(busy: &Arc<AtomicUsize>) -> Self {
        busy.fetch_add(1, Ordering::SeqCst);
        Self(busy.clone())
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// The JSON-RPC reply to one message; `None` for one that wants none.
fn answer(tools: &dyn BotTools, caller: &Caller, message: &Value) -> Option<Value> {
    if !message.is_object() {
        return Some(failure(Value::Null, -32600, "Invalid request"));
    }
    let id = message.get("id")?.clone();
    let params = &message["params"];
    let result = match message["method"].as_str() {
        Some("initialize") => {
            let asked = params["protocolVersion"].as_str();
            let version = asked.filter(|v| PROTOCOLS.contains(v)).unwrap_or(PROTOCOL);
            json!({
                "protocolVersion": version,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": NAME, "version": env!("CARGO_PKG_VERSION")},
            })
        }
        Some("ping") => json!({}),
        Some("tools/list") => json!({"tools": tools.tools(caller)}),
        Some("tools/call") => call(tools, caller, params),
        _ => return Some(failure(id, -32601, "Method not found")),
    };
    Some(json!({"jsonrpc": "2.0", "id": id, "result": result}))
}

fn failure(id: Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

fn call(tools: &dyn BotTools, caller: &Caller, params: &Value) -> Value {
    let name = params["name"].as_str().unwrap_or_default();
    let empty = json!({});
    let args = params.get("arguments").unwrap_or(&empty);
    let done = tools.call(caller, name, args);
    let (text, is_error) = match done {
        Ok(value) => (value.to_string(), false),
        Err(e) => {
            log::warn!("a bot's tool {name} failed: {e}");
            (e.public_message(), true)
        }
    };
    json!({"content": [{"type": "text", "text": text}], "isError": is_error})
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    struct Fake;

    impl BotTools for Fake {
        fn tools(&self, _: &Caller) -> Vec<Value> {
            vec![json!({"name": "echo"})]
        }

        fn call(&self, caller: &Caller, name: &str, _: &Value) -> AppResult<Value> {
            Ok(json!(format!("{} ran {name}", caller.bot_id)))
        }
    }

    fn temp() -> (PathBuf, Arc<BotServer>, Grant) {
        let dir = std::env::temp_dir().join(format!("tiny-coder-bot-server-{}", new_id()));
        let server = Arc::new(BotServer::new(dir.clone(), Arc::new(Fake)));
        let caller = Caller {
            bot_id: "b".into(),
            model: "sonnet".into(),
            effort: "high".into(),
            permission: Permission::Edit,
            onward: false,
        };
        let grant = server.grant(caller).unwrap();
        (dir, server, grant)
    }

    /// The `Authorization` value, as a CLI gets it.
    fn bearer(grant: &Grant) -> String {
        let raw = fs::read_to_string(&grant.file).unwrap();
        let headers: Value = serde_json::from_str(&raw).unwrap();
        headers["Authorization"].as_str().unwrap().to_string()
    }

    fn post(url: &str, headers: &[(&str, &str)], method: &str, params: Value) -> (u16, String) {
        let config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .proxy(None)
            .timeout_global(Some(std::time::Duration::from_secs(5)))
            .build();
        let mut request = ureq::Agent::new_with_config(config).post(url);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let message = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
        let mut response = request.send(message.to_string()).unwrap();
        let status = response.status().as_u16();
        (status, response.body_mut().read_to_string().unwrap())
    }

    #[test]
    fn a_granted_token_can_list_and_call_the_tools() {
        let (dir, _server, grant) = temp();
        let (url, token) = (grant.target().url, bearer(&grant));
        let auth = [("Authorization", token.as_str())];

        let (listed, list) = post(&url, &auth, "tools/list", json!({}));
        let (called, result) = post(&url, &auth, "tools/call", json!({"name": "echo"}));

        assert_eq!((listed, called), (200, 200));
        assert!(list.contains(r#""name":"echo""#), "{list}");
        assert!(result.contains("b ran echo"), "{result}");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_a_live_token_from_outside_a_web_page_gets_in() {
        let (dir, _server, grant) = temp();
        let (url, token, file) = (grant.target().url, bearer(&grant), grant.file.clone());
        let auth = ("Authorization", token.as_str());
        let ask = |headers: &[(&str, &str)]| post(&url, headers, "tools/list", json!({})).0;

        assert_eq!(ask(&[]), 401);
        assert_eq!(ask(&[("Authorization", "Bearer unknown")]), 401);
        assert_eq!(ask(&[auth, ("Origin", "http://127.0.0.1")]), 403);

        drop(grant);

        assert_eq!(ask(&[auth]), 401);
        assert!(!file.exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_token_is_only_in_a_file_of_the_users_own() {
        let (dir, _server, grant) = temp();
        let token = bearer(&grant).replace("Bearer ", "");

        let command = grant.target().headers.unwrap();
        let mode = fs::metadata(&grant.file).unwrap().permissions().mode();

        assert!(!command.contains(&token));
        assert_eq!(mode & 0o777, 0o600);
        fs::remove_dir_all(dir).unwrap();
    }
}
