---
name: tauri-patterns
description: "Trigger: Tauri system tray, app menu, single instance, file dialog, drag and drop, SQLite, rusqlite, Channel, background tasks, Tauri events. Build common Tauri 2.0 desktop app architectures."
license: Apache-2.0
metadata:
  author: "oscarprdev"
  version: "1.0"
---

## Activation Contract

Load when adding a recurring desktop feature to a Tauri 2.0 app: tray icon, application menu, hide-to-tray, single instance, file open/save, drag and drop, local database, command/event/channel design, long-running background work. Project layout and build belong to `tauri-fundamentals`, webview code to `tauri-frontend`. A project skill wins on its own conventions.

## Hard Rules

- Every plugin has four parts: Cargo crate (with features), `.plugin(...)` on the builder, a capability permission, and the JS package only if the webview calls it.
- Commands return `Result<T, E>` with a serializable error and never `unwrap()` on user input or IO. A panic in a command can take the backend down.
- Sync commands run on the main thread: anything slow or blocking is an `async` command, with `spawn_blocking` for CPU or blocking IO.
- Never trust a path, id or argument from the webview. A command that takes a raw path is an arbitrary file read or write; scope it.
- Scope file permissions to the directories the app needs. No `$HOME/**`, no blanket `fs:*`.
- Push with events or channels; never poll from JS with `setInterval`.
- Every `listen()` is unsubscribed. Every background task can be stopped and is started at most once.
- Shared mutable state lives in `app.manage(...)` behind a `Mutex`. A SQLite `Connection` is never shared bare.
- Open the database in the app data dir (`app.path().app_data_dir()`), never a relative path.
- Check versions first; use Tauri 2 APIs and feature flags (`tray-icon`), not v1.

## Decision Gates

| Task | Read |
|------|------|
| Tray, hide to tray, application menu, single instance | [tray-menu-lifecycle](references/tray-menu-lifecycle.md) |
| Dialogs, read/write files, drag and drop, SQLite | [files-data](references/files-data.md) |
| Commands, errors, events, channels, background tasks | [ipc-background](references/ipc-background.md) |
| Pre-ship check or review | [finish-gate](references/finish-gate.md) |

## Execution Steps

1. Recon: Tauri version and features, plugins in `Cargo.toml` and `lib.rs`, `capabilities/`, window labels.
2. Pick the pattern and where each piece runs (Rust vs webview) before writing code.
3. Add the plugin on all four sides and the narrowest permissions and scopes.
4. Cover failure paths: user cancels the dialog, file missing, second instance, task already running.
5. Run [finish-gate](references/finish-gate.md), then `cargo check`, `cargo clippy` and the frontend checks. Run the app only if the project allows it.
6. Report per the Output Contract.

## Output Contract

Return files changed, versions and features relied on, plugins and capabilities added with their scopes, commands and events introduced, platforms tested or not (tray and menus behave differently per OS), checks run, and `Not verified` items.

## References

All files live in `references/`, one per gate row above.
