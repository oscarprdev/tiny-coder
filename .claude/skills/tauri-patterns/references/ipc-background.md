# IPC and background work

Three channels between Rust and the webview. Pick by direction and volume.

| Need | Use |
|------|-----|
| Webview asks, Rust answers once | Command (`invoke`) |
| Rust notifies occasionally (a few per second at most) | Event (`emit` / `listen`) |
| Rust streams ordered, high-volume data for one call | `Channel` |
| Webview shows live state | Rust emits on change; never `setInterval` polling |

## Commands

```rust
#[derive(serde::Serialize)]
struct User { id: u32, name: String, email: String }

#[derive(Debug, thiserror::Error)]
enum Error {
    #[error("user {0} not found")]
    NotFound(u32),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

// Errors cross the boundary as strings
impl serde::Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

#[tauri::command]
async fn fetch_user(id: u32) -> Result<User, Error> {
    if id == 0 { return Err(Error::NotFound(id)); }
    Ok(User { id, name: "Alice".into(), email: "alice@example.com".into() })
}

// Register every command once
.invoke_handler(tauri::generate_handler![fetch_user])
```

```typescript
import { invoke } from "@tauri-apps/api/core";

interface User { id: number; name: string; email: string }
const user = await invoke<User>("fetch_user", { id: 1 });
```

- `async` commands run on the async runtime; sync commands run on the main thread and freeze the UI if slow. Mark IO and CPU work `async`; use `spawn_blocking` for blocking calls.
- An `async` command with borrowed arguments (`&str`, `State<'_, T>`) must return `Result`.
- No `unwrap()`: return the error. Do not leak internals (SQL text, absolute paths) in error strings shown to users.
- Argument names are camelCase in JS and snake_case in Rust.
- Add `tokio` to `Cargo.toml` (`features = ["time", "sync"]`) if the command uses `tokio::time`, or use `tauri::async_runtime`.

## Events (Rust pushes)

```rust
use tauri::{AppHandle, Emitter};

#[derive(Clone, serde::Serialize)]
struct Progress { percent: u8 }

#[tauri::command]
async fn start_processing(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn(async move {
        for percent in 0..=100u8 {
            if app.emit("progress", Progress { percent }).is_err() { return; } // window gone
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        let _ = app.emit("complete", "Done!");
    });
    Ok(())
}
```

```typescript
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";

// Subscribe before starting the work so early events are not missed
const unlistenProgress = await listen<{ percent: number }>("progress", (e) => setPercent(e.payload.percent));
const unlistenComplete = await listen<string>("complete", () => {
  unlistenProgress();
  unlistenComplete();
});
await invoke("start_processing");
```

Also unsubscribe if the component unmounts first. `emit` broadcasts to all windows; `emit_to("label", ...)` targets one. Payloads are `Clone + Serialize`; keep them small.

## Channel (streaming)

```rust
use tauri::ipc::Channel;

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase", tag = "event", content = "data")]
enum LogEvent {
    Line { text: String },
    Finished,
}

#[tauri::command]
async fn stream_logs(on_event: Channel<LogEvent>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        for text in read_log_lines() {                       // your own reader
            if on_event.send(LogEvent::Line { text }).is_err() { return; } // webview closed the channel
        }
        let _ = on_event.send(LogEvent::Finished);
    });
    Ok(())
}
```

```typescript
import { Channel, invoke } from "@tauri-apps/api/core";

type LogEvent = { event: "line"; data: { text: string } } | { event: "finished" };

const onEvent = new Channel<LogEvent>();
onEvent.onmessage = (msg) => {
  if (msg.event === "line") append(msg.data.text);
};
await invoke("stream_logs", { onEvent });
```

A channel is tied to one invocation, ordered, and cheaper than an event per item. Use it for progress, logs, downloads and file chunks.

## Background tasks

One task, started at most once, stoppable, observable.

```rust
use std::sync::Mutex;
use tauri::{async_runtime::JoinHandle, AppHandle, Emitter, State};

#[derive(Default)]
struct SyncTask(Mutex<Option<JoinHandle<()>>>);

#[tauri::command]
async fn start_sync(app: AppHandle, state: State<'_, SyncTask>) -> Result<(), String> {
    let mut slot = state.0.lock().map_err(|e| e.to_string())?;
    if slot.is_some() {
        return Err("Sync already in progress".into());
    }
    *slot = Some(tauri::async_runtime::spawn(async move {
        loop {
            match perform_sync().await {                      // your own function
                Ok(count) => { let _ = app.emit("sync-progress", count); }
                Err(e) => { let _ = app.emit("sync-error", e.to_string()); }
            }
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        }
    }));
    Ok(())
}

#[tauri::command]
async fn stop_sync(state: State<'_, SyncTask>) -> Result<(), String> {
    let mut slot = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(handle) = slot.take() {
        handle.abort(); // takes effect at the next await
    }
    Ok(())
}

// Register state once: .manage(SyncTask::default())
```

- Storing the `JoinHandle` makes "already running" and "stop" exact; a `Mutex<bool>` flag lets two loops overlap after stop then start.
- `abort()` cancels at an await point. If a sync step must finish its transaction, use a `tokio_util::sync::CancellationToken` and check it between steps.
- Do not hold a `std::sync::Mutex` guard across an `.await`; take what you need, drop the guard, then await.
- Tasks started in `setup` belong to the app's lifetime; stop them on `RunEvent::Exit` when they hold resources.
- Report failures through an error event or the returned state, never only to stdout.

## Webview polling anti-pattern

`setInterval(() => invoke("get_status"), 1000)` costs an IPC round trip per tick per window, even when nothing changed. Emit from Rust when the value changes, and let the webview fetch once on mount for the initial value.
