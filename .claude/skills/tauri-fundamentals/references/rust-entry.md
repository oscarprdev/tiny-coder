# Rust entry point, dependencies and platform detection

## main.rs and lib.rs

```rust
// src-tauri/src/main.rs
// Hide the console window on Windows release builds
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    my_app_lib::run();
}
```

```rust
// src-tauri/src/lib.rs
use tauri::Manager;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! Welcome to Tauri.", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![greet])
        .setup(|app| {
            let window = app
                .get_webview_window("main")
                .ok_or("main window is not defined in tauri.conf.json")?;
            window.set_title("My Tauri App")?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

`Cargo.toml` needs the library target so mobile can load it:

```toml
[lib]
name = "my_app_lib"
crate-type = ["staticlib", "cdylib", "rlib"]
```

Rules:

- `main.rs` stays thin; everything lives in `lib.rs` so desktop and mobile share it.
- Pass every command to one `generate_handler![...]` call; a second `invoke_handler` replaces the first.
- Each plugin is installed three ways: Cargo crate, `.plugin(...)` on the builder, and a capability permission. The JS package (`@tauri-apps/plugin-*`) is added only if the frontend calls it.
- Prefer `?` and `.ok_or(...)` in `setup` over `unwrap()`: a missing window label should fail with a message, not a panic. Commands return `Result<T, E>` with a serializable error, never panic on user input.
- Command functions that create windows, or that await, are `async`. Long synchronous work in a sync command blocks the main thread; use `async` with `tauri::async_runtime::spawn_blocking`.
- Shared state: `app.manage(State)` and `tauri::State<'_, T>` in commands, with `Mutex` only where mutation is needed.

## Frontend call

```typescript
import { invoke } from "@tauri-apps/api/core";

const message = await invoke<string>("greet", { name: "World" });
```

JS argument keys are camelCase by default and map to Rust snake_case parameters (`user_id` becomes `userId`). More frontend patterns in `tauri-frontend`.

## Cargo.toml

```toml
[package]
name = "my-app"
version = "0.1.0"
edition = "2021"

[dependencies]
tauri = { version = "2", features = [] }
tauri-plugin-opener = "2"
serde = { version = "1", features = ["derive"] }
serde_json = "1"

[build-dependencies]
tauri-build = { version = "2", features = [] }

[profile.release]
panic = "abort"       # smaller binary, no unwinding
codegen-units = 1     # better optimization, slower compile
lto = true            # link-time optimization
opt-level = "s"       # optimize for size ("3" for speed)
strip = true          # remove symbols
```

Keep `tauri`, `tauri-build`, the CLI and the JS API on the same major, and plugins in step. `panic = "abort"` means a panic kills the app; handle errors explicitly. Release builds compile much slower with `lto` and one codegen unit; keep them out of the day-to-day dev profile.

## Environment and platform detection

```rust
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|_app| {
            if cfg!(debug_assertions) {
                println!("Running in development mode");
            } else {
                println!("Running in production mode");
            }

            if cfg!(target_os = "macos") {
                println!("Running on macOS");
            } else if cfg!(target_os = "windows") {
                println!("Running on Windows");
            } else if cfg!(target_os = "linux") {
                println!("Running on Linux");
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

- `cfg!` evaluates at compile time and still compiles both branches. Use `#[cfg(target_os = "...")]` when the code only exists on one platform (platform crates, APIs).
- Also `target_os = "ios" | "android"`, and the `mobile` / `desktop` cfg aliases Tauri defines.
- In the frontend, read the platform with `@tauri-apps/plugin-os` (`platform()`), not user-agent sniffing.
- Do not use `println!` for production logging; use `tauri-plugin-log`.
