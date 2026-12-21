# Errors and state

## Error type

The error returned by a command must implement `Serialize`. Most error types (`std::io::Error`, `rusqlite::Error`) do not, and a plain `to_string()` loses structure and leaks internals. Define one app error and serialize it as `{ kind, message }` so TypeScript can branch on `kind`.

```rust
use serde::{ser::SerializeStruct, Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("not found: {0}")]
    NotFound(String),
    #[error("permission denied: {0}")]
    PermissionDenied(String),
    #[error("invalid input: {0}")]
    InvalidInput(String),
    #[error(transparent)]
    Database(#[from] rusqlite::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Http(#[from] reqwest::Error),
    #[error(transparent)]
    Tauri(#[from] tauri::Error),
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        // Expected errors speak to the user; internal ones are logged and reduced to a safe message
        let (kind, message) = match self {
            AppError::NotFound(m) => ("notFound", m.clone()),
            AppError::PermissionDenied(m) => ("permissionDenied", m.clone()),
            AppError::InvalidInput(m) => ("invalidInput", m.clone()),
            internal => {
                log::error!("internal command error: {internal:?}");
                ("internal", "Something went wrong".to_string())
            }
        };
        let mut s = serializer.serialize_struct("AppError", 2)?;
        s.serialize_field("kind", kind)?;
        s.serialize_field("message", &message)?;
        s.end()
    }
}

pub type AppResult<T> = Result<T, AppError>;
```

Commands then return `AppResult<T>` and use `?` freely thanks to the `#[from]` conversions. `.map_err(|e| e.to_string())` everywhere is the pattern to remove: it flattens every failure into prose the UI can only print.

Rules:

- Do not put absolute paths, SQL text, tokens or stack traces in `message`. Log them in Rust.
- Add a kind only when the UI reacts differently to it; do not mirror every Rust variant.
- A panic is not an error contract: it aborts the command and can abort the process with `panic = "abort"`.
- `Display` strings are English UI copy. If the UI is localized, return the `kind` and let the frontend choose the text.

### Frontend

```typescript
import { invoke } from "@tauri-apps/api/core";

export type AppErrorKind = "notFound" | "permissionDenied" | "invalidInput" | "internal";
export interface AppError {
  kind: AppErrorKind;
  message: string;
}

export function isAppError(e: unknown): e is AppError {
  return typeof e === "object" && e !== null && "kind" in e && "message" in e;
}

export async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw isAppError(e) ? e : ({ kind: "internal", message: String(e) } satisfies AppError);
  }
}

try {
  const doc = await call<Document>("load_document", { name: "todo" });
} catch (e) {
  if (isAppError(e) && e.kind === "notFound") showEmptyState();
  else showToast((e as AppError).message);
}
```

A rejected `invoke` carries whatever Rust serialized: a string for `Result<T, String>`, an object for the struct above. Commands that fail before running (unknown command, missing argument, permission denied) reject with a string, which `call` wraps as `internal`.

## Managed state

```rust
use std::sync::Mutex;
use tauri::{Manager, State};

struct Counter(Mutex<i32>);
struct Db(Mutex<rusqlite::Connection>);

#[tauri::command]
fn increment(counter: State<'_, Counter>) -> AppResult<i32> {
    let mut n = counter.0.lock().map_err(|_| AppError::InvalidInput("state poisoned".into()))?;
    *n += 1;
    Ok(*n)
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            app.manage(Db(Mutex::new(rusqlite::Connection::open(dir.join("app.db"))?)));
            app.manage(Counter(Mutex::new(0)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![increment])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

Rules:

- `State<'_, T>` must name the exact type passed to `manage`; a missing or mismatched type panics at the first call. One `manage` per type: a second call for the same type is ignored.
- Prefer one small state type per concern (`Db`, `Counter`, `Settings`) to one big `AppState` behind a single lock; contention and lock ordering get simpler.
- The database file lives in `app_data_dir()`. A relative `Connection::open("app.db")` depends on the working directory and breaks in installed apps.
- `std::sync::Mutex` is right when the lock is not held across `.await`. Use `tokio::sync::Mutex` or `RwLock` only when it must be.
- Handle a poisoned lock as an error, not with `.unwrap()`. Keep critical sections short; copy data out and drop the guard before slow work.
- `State` already shares through an `Arc`; do not wrap managed values in another `Arc`.
- Outside commands read state through `app.state::<T>()` (needs `Manager`).

### Async-friendly state

```rust
use std::collections::HashMap;
use tokio::sync::RwLock;

#[derive(Default)]
struct Cache(RwLock<HashMap<String, String>>);

#[tauri::command]
async fn get_cached(key: String, cache: State<'_, Cache>) -> AppResult<Option<String>> {
    Ok(cache.0.read().await.get(&key).cloned())
}

#[tauri::command]
async fn set_cached(key: String, value: String, cache: State<'_, Cache>) -> AppResult<()> {
    if key.len() > 256 || value.len() > 64 * 1024 {
        return Err(AppError::InvalidInput("key or value too large".into()));
    }
    cache.0.write().await.insert(key, value);
    Ok(())
}
```

`.manage(Cache::default())` and `tokio = { version = "1", features = ["sync"] }`. Bound the size of anything the webview can grow.
