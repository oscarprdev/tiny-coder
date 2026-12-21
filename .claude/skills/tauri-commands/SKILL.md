---
name: tauri-commands
description: "Trigger: tauri::command, invoke_handler, generate_handler, Tauri State, AppHandle, command errors, serde IPC types, mockIPC. Design type-safe Rust and TypeScript IPC commands for Tauri 2.0."
license: Apache-2.0
metadata:
  author: "oscarprdev"
  version: "1.0"
---

## Activation Contract

Load when writing, changing or reviewing Tauri 2.0 commands: signatures, arguments, return types, errors, managed state, injected parameters, module layout, TypeScript wrappers, command permissions, command tests. Events, channels and background tasks are in `tauri-patterns`; frontend components in `tauri-frontend`; project setup in `tauri-fundamentals`. A project skill wins on its own conventions.

## Hard Rules

- A command is a public API. The webview is untrusted: validate every argument, never take raw paths or URLs, check the calling window label for sensitive commands.
- Thin commands: validate, call a plain Rust module, map the result. Business logic lives outside the command so it is testable without Tauri.
- Errors are a serializable type (`kind` + `message`), never a raw `String` of internals and never an unserializable error. Log the detail, return the safe message.
- Sync commands run on the main thread. IO, network, database and CPU work is `async` (blocking calls in `spawn_blocking`).
- Typed structs for inputs and outputs, not strings and loose JSON. Serde renames and the TypeScript types are written together and tested together.
- Never `unwrap()` a lock, a path, a window or user input inside a command.
- Large or binary payloads use `tauri::ipc::Response` / `Request` (raw bytes) or a `Channel`, never `Vec<u8>` as JSON, and never the same big value on every call.
- One handler list: every command registered exactly once in a single `generate_handler![...]`.
- Check the installed Tauri version; use v2 imports (`@tauri-apps/api/core`, `tauri::Emitter`, `tauri::Manager`).

## Decision Gates

| Task | Read |
|------|------|
| Signatures, arguments, naming, async, injected params, raw bytes | [command-basics](references/command-basics.md) |
| Error types, error shape for TypeScript, managed state | [errors-state](references/errors-state.md) |
| Rust/TS type contracts, module layout, permissions, tests | [types-contracts](references/types-contracts.md) |
| Pre-ship check or review | [finish-gate](references/finish-gate.md) |

## Execution Steps

1. Recon: Tauri version, `lib.rs` handler list, existing `AppError`, managed state types, `commands/` layout, TS wrapper module.
2. Name the operation and its contract (arguments, result, error kinds) before code. One command, one job.
3. Write the domain function, then the thin command, then register it once.
4. Mirror the types in TypeScript through the single typed wrapper; map errors to a discriminated union.
5. Add the capability or app-manifest permission if the project gates commands.
6. Run [finish-gate](references/finish-gate.md), then `cargo check`, `cargo clippy`, `cargo test` and the frontend checks.
7. Report per the Output Contract.

## Output Contract

Return commands added or changed with their Rust and TypeScript signatures, error kinds, state touched, permissions, files changed, checks run with results, and `Not verified` items (running app, per-platform behavior).

## References

All files live in `references/`, one per gate row above.
