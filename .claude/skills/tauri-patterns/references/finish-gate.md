# Finish gate

Run over the diff before calling Tauri pattern work done. Each row is a pattern to read or grep for, and the fix.

| Detection | Fix |
|-----------|-----|
| `CloseRequested` handler with `prevent_close()` and no `hide()` | Hide the window; provide Quit in the tray or menu |
| Tray built with a feature missing (`tray-icon` not in `tauri` features) | Enable the feature |
| Tray as the only way to reach the app | Keep a window or menu path; Linux tray support varies |
| App menu without predefined Edit items on macOS | Add `undo/redo/cut/copy/paste/select_all` |
| `fs:allow-read`, `fs:allow-write` or other made-up permission ids | `fs:allow-read-text-file`, `fs:allow-write-text-file`, etc. |
| fs scope of `$HOME/**` or `**`, or blanket `fs:default` plus broad scope | Scope to `$APPDATA/**` or dialog-picked paths only |
| `#[tauri::command] fn read_file(path: String)` reading any path | Pick the path in Rust, or canonicalize and confine to an allowed base dir |
| Path from `args`, a drop event or the webview used without validation | Validate extension, existence and base dir first |
| Dialog result used without a cancel (`null`) check | Handle `None`/`null` |
| `Connection::open("app.db")` or any relative DB path | `app.path().app_data_dir()` + `create_dir_all` |
| `Connection` in state without `Mutex`, or guard held across `.await` | `Mutex<Connection>`, drop the guard first, or use a pool |
| SQL built with `format!` or string concatenation | Bind parameters (`$1`, `?1`) |
| `sql:allow-execute` granted though the webview only reads | Drop it, or move writes into Rust commands |
| Edited an old migration | Add a new migration version |
| `.unwrap()` in a command or event emit | Return `Result`, log or ignore `emit` errors deliberately |
| Slow or blocking sync command | `async` plus `spawn_blocking` |
| Mutually exclusive state flag for a task (`Mutex<bool>`) | Store the `JoinHandle` or a `CancellationToken` |
| Background task with no stop path, or started twice | Single slot in managed state, `abort()` or cancel token |
| `setInterval` + `invoke` to watch backend state | Emit events from Rust |
| `listen()` result discarded | Keep and call the unlisten function |
| Listener registered after the `invoke` that starts the work | Subscribe first |
| High-volume stream sent as thousands of events | `Channel` |
| `tokio::` used without a `tokio` dependency | Add `tokio` with the needed features or use `tauri::async_runtime` |
| Single-instance plugin registered after others, or on mobile targets | Register first, behind `#[cfg(desktop)]` |
| Document-based app without single instance | Add the plugin and handle `args` |
| Plugin in Cargo but not in `.plugin(...)` or capabilities | Complete all four sides |
| Unused plugin in a sample (shell, etc.) | Remove it |
| Behavior tested on one OS | Tray, menus, drag and drop differ per OS; list untested ones |

## Review output format

One finding per line, `must-fix` then `consider`, grouped by file:

```text
must-fix · files · src-tauri/src/lib.rs:41 · read_file takes an arbitrary path from the webview · open the dialog in Rust or confine to app data dir
consider · background · src-tauri/src/sync.rs:12 · Mutex<bool> flag allows overlapping loops · store the JoinHandle
```

State the reason, not only the rule. If nothing fails, say so in one line; never invent findings.

## Before you stop

Checks run with results: `cargo check`, `cargo clippy`, `cargo test` if present, frontend lint, typecheck and build. What you could not verify (running app, tray or menu per OS, drag and drop, installed build) is `Not verified`, with the reason.
