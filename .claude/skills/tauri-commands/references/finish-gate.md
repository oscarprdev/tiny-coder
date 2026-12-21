# Finish gate

Run over the diff before calling command work done. Each row is a pattern to read or grep for, and the fix.

| Detection | Fix |
|-----------|-----|
| Command takes `path: String` and reads or writes it | Take a name or id and build the path in Rust, or pick the path in a Rust dialog; confine to an allowed base dir |
| Command takes any `url: String` and fetches it | Fixed endpoint, or `https` plus host allowlist and no private addresses |
| `Result<T, String>` with `.map_err(\|e\| e.to_string())` everywhere | `AppError` with `kind` + `message`, `#[from]` conversions |
| Error type lacking `Serialize`, or `Display` of internals sent to the UI | Manual `Serialize`; log the detail, return a safe message |
| `.unwrap()` / `.expect()` on a lock, path, window or argument in a command | `?` with an error, handle poisoned locks |
| Sync command doing IO, network, DB or heavy CPU | `async`, `spawn_blocking` for blocking work |
| `async` command with `&str` or `State<'_, T>` args and no `Result` return | Return `Result` |
| `MutexGuard` held across `.await` | Copy data out, drop the guard, then await; `tokio::sync` only if it must span awaits |
| `State<'_, T>` where `T` is never passed to `manage` | `.manage(T)` in the builder or `setup` |
| One giant `AppState` with several unrelated locks | Split by concern |
| Relative `Connection::open("app.db")` | `app.path().app_data_dir()` + `create_dir_all` |
| Struct returned to JS without `#[serde(rename_all = "camelCase")]` while TS uses camelCase | Add it to the struct (and enum variants) |
| TS type differs from the Rust struct (missing field, wrong nullability) | Update both, or generate the TS types |
| `i64`/`u64` ids that can exceed 2^53 | Serialize as string |
| `Vec<u8>` returned or accepted through JSON | `tauri::ipc::Response` / raw `Request`, or a `Channel` |
| Same large payload returned on every call | Send once and cache, page, or stream |
| `invoke("name")` strings spread across components | One typed wrapper module |
| Parameter names changed in Rust, key unchanged in JS (`perPage` vs `per_page`) | Match camelCase keys; test the call |
| Command registered twice, in two `invoke_handler` calls, or not at all | One `generate_handler![...]` containing every command |
| `pub` command defined in `lib.rs` | Move it to `commands/` and register by path |
| Business logic inside the command body | Move to a `services/` module with unit tests |
| Command that does several unrelated jobs | Split into focused commands |
| Sensitive command callable from every window | Check `window.label()`, or add app-manifest permissions |
| New command with no test of its contract | Rust test on the service; `mockIPC` test on the wrapper |
| Missing `use tauri::{Emitter, Manager}` (`emit`, `path()`) | Import the trait |
| `tokio` / `reqwest` / `thiserror` used without the dependency or feature | Add to `Cargo.toml` |

## Review output format

One finding per line, `must-fix` then `consider`, grouped by file:

```text
must-fix · security · src-tauri/src/commands/files.rs:14 · read_file reads any path from the webview · take a note name, build the path under app_data_dir
consider · types · src/lib/commands.ts:22 · listUsers return type not mirrored from User · generate it or add createdAt
```

State the reason, not only the rule. If nothing fails, say so in one line; never invent findings.

## Before you stop

Checks run with results: `cargo check`, `cargo clippy`, `cargo test`, frontend lint, typecheck and tests. What you could not verify (the running app, a real IPC round trip, permission rejection per window, other platforms) is `Not verified`, with the reason.
