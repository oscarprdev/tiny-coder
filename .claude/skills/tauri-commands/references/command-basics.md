# Command basics

A command is a Rust function with `#[tauri::command]` that the webview calls by name. Arguments and results cross as JSON through serde. Treat each command like a REST endpoint: a discrete operation, well named, with a clear input and output contract.

## Simple command

```rust
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}!", name)
}

tauri::Builder::default().invoke_handler(tauri::generate_handler![greet])
```

```typescript
import { invoke } from "@tauri-apps/api/core";

const greeting = await invoke<string>("greet", { name: "Alice" });
```

`generate_handler!` is called once with every command. A second `invoke_handler` replaces the first.

## Several arguments and a typed result

```rust
use serde::Serialize;

#[derive(Serialize)]
struct SearchResult {
    items: Vec<String>,
    total: usize,
}

#[tauri::command]
fn search(query: &str, page: usize, per_page: usize) -> Result<SearchResult, AppError> {
    if query.trim().is_empty() || per_page == 0 || per_page > 100 {
        return Err(AppError::InvalidInput("query or page size out of range".into()));
    }
    Ok(search_service::run(query, page, per_page)) // logic lives in a plain module
}
```

```typescript
interface SearchResult {
  items: string[];
  total: number;
}

const results = await invoke<SearchResult>("search", {
  query: "tauri",
  page: 1,
  perPage: 20, // camelCase in JS maps to snake_case in Rust
});
```

## Naming

Rust `snake_case` parameters map to camelCase keys in JS. Override per command only when a frozen contract demands it:

```rust
#[tauri::command(rename_all = "snake_case")]
fn get_user_data(user_id: i64) -> UserData { /* ... */ }
// invoke("get_user_data", { user_id: 123 })
```

The command name in `invoke("...")` is the Rust function name exactly. Rename the function, and every `invoke` string changes; keep all of them in one typed wrapper module.

## Async commands

```rust
#[tauri::command]
async fn read_note(app: tauri::AppHandle, name: String) -> Result<String, AppError> {
    // never a raw path from the webview: validate a name, build the path in Rust
    if name.is_empty() || name.contains(['/', '\\']) || name.contains("..") {
        return Err(AppError::InvalidInput("invalid note name".into()));
    }
    let path = app.path().app_data_dir()?.join("notes").join(format!("{name}.md"));
    Ok(tokio::fs::read_to_string(path).await?)
}
```

(`tokio = { version = "1", features = ["fs"] }`, `use tauri::Manager;`.)

- Sync commands run on the main thread: a slow one freezes the whole UI. Anything touching IO, network, a database or heavy CPU is `async`; blocking calls go in `tauri::async_runtime::spawn_blocking`.
- An `async` command with borrowed arguments (`&str`, `State<'_, T>`) must return `Result`.
- Never hold a `std::sync::MutexGuard` across `.await`.

### Network calls

```rust
#[tauri::command]
async fn fetch_status(client: tauri::State<'_, reqwest::Client>) -> Result<serde_json::Value, AppError> {
    Ok(client
        .get("https://api.example.com/status") // fixed endpoint, not a webview-supplied URL
        .send().await?
        .error_for_status()?
        .json().await?)
}

// setup: one shared client with a timeout
app.manage(reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).build()?);
```

A command that accepts any URL is an open proxy into the user's network (SSRF). If the URL must come from the webview, parse it with `url::Url`, require `https`, check the host against an allowlist and refuse private and loopback addresses.

## Injected parameters

Tauri fills these by type; they are not part of the JS arguments:

| Parameter | Gives |
|-----------|-------|
| `AppHandle` | App-wide access: `path()`, `emit`, windows, state |
| `WebviewWindow` | The calling window; check `window.label()` for authorization |
| `State<'_, T>` | A value registered with `.manage(T)` |
| `Channel<T>` | A stream back to this invocation |
| `tauri::ipc::Request` | Raw body and headers |

```rust
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[tauri::command]
fn with_window(window: WebviewWindow) -> String {
    format!("Called from window: {}", window.label())
}

#[tauri::command]
async fn with_app_handle(app: AppHandle) -> Result<(), AppError> {
    let data_dir = app.path().app_data_dir()?;
    log::debug!("data dir: {data_dir:?}");
    app.emit("backend-event", "something happened")?; // all windows
    Ok(())
}

#[tauri::command]
fn admin_only(window: WebviewWindow) -> Result<(), AppError> {
    if window.label() != "admin" {
        return Err(AppError::PermissionDenied("not allowed from this window".into()));
    }
    Ok(())
}
```

`Emitter` is needed for `emit`, `Manager` for `path()`, `get_webview_window` and `state()`.

## Optional arguments

```rust
#[tauri::command]
fn find_user(id: Option<i64>, name: Option<String>) -> Result<Option<User>, AppError> {
    if id.is_none() && name.is_none() {
        return Err(AppError::InvalidInput("id or name required".into()));
    }
    Ok(user_service::find(id, name.as_deref()))
}
```

```typescript
const byId = await invoke<User | null>("find_user", { id: 42 }); // omitted keys become None
const byName = await invoke<User | null>("find_user", { name: "Alice" });
```

`Option<T>` arguments may be omitted or `null`; `None` returns as `null`.

## Large and binary payloads

`Vec<u8>` serializes as a JSON array of numbers: slow and big. Use raw bodies and `Response`:

```rust
use tauri::ipc::{InvokeBody, Request, Response};

#[tauri::command]
async fn upload(request: Request<'_>) -> Result<(), AppError> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::InvalidInput("expected raw bytes".into()));
    };
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| AppError::InvalidInput("missing x-file-name".into()))?;
    upload_service::store(name, bytes).await
}

#[tauri::command]
async fn read_thumbnail(id: u32) -> Result<Response, AppError> {
    Ok(Response::new(thumbnail_service::load(id).await?)) // JS receives an ArrayBuffer
}
```

```typescript
await invoke("upload", bytes /* Uint8Array */, { headers: { "x-file-name": "photo.png" } });
const buf = await invoke<ArrayBuffer>("read_thumbnail", { id: 7 });
```

For long sequences use a `Channel`. Do not resend a large dataset on every call: send it once and cache it in the webview, or page it.
