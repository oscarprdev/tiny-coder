# Finish gate

Run over the diff before calling Tauri work done. Each row is a pattern to read or grep for, and the fix.

| Detection | Fix |
|-----------|-----|
| Node APIs (`fs`, `path`, `child_process`, `require`) in frontend code | Rust command or Tauri plugin |
| Heavy loops, parsing or file processing in the frontend | Move to an `async` Rust command |
| `"csp": null`, `*` sources, or no `app.security.csp` | Strict CSP, add origins one by one |
| `core:default` or broad permission sets where one permission would do | Narrow permissions per window label |
| New command or plugin with no capability entry | Add the permission to `capabilities/*.json` |
| `capabilities` window label that no window uses, or a new window label with no capability | Align labels |
| `tauri.allowlist`, `@tauri-apps/api/tauri`, v1 config keys | Tauri 2 config, `@tauri-apps/api/core` |
| `invoke_handler` called twice | One `generate_handler![...]` with all commands |
| `.unwrap()` / `.expect()` on user input, windows or IO inside commands | Return `Result` with a serializable error |
| Sync command that creates a window or does long work | `async`, `spawn_blocking` for CPU or blocking IO |
| `panic = "abort"` with code relying on catching panics | Handle errors explicitly |
| `[profile.release]` missing for a shipping app | Add `lto`, `codegen-units = 1`, `opt-level`, `strip` |
| Benchmark or size claim from a debug build | Re-measure with `--release` |
| `identifier` changed, ends in `.app`, or is a placeholder (`com.tauri.dev`) | Set the final reverse-DNS id once |
| `devUrl` port differs from the frontend dev server | Align both; `strictPort` in Vite |
| `bundle.icon` lists files that do not exist | Run `tauri icon` on the source PNG, commit `icons/` |
| `RUST_LOG` relied on with no logger | Add `tauri-plugin-log` or `env_logger` |
| `devtools` feature enabled in release `Cargo.toml` | Gate it behind a debug-only feature |
| Plugin crate added but not `.plugin(...)`-registered, or JS package added with no crate | Install all sides (crate, builder, capability, JS) |
| Rendering code tested on one OS only | Test WebView2, WebKit and WebKitGTK; list untested ones |
| Signing keys, passwords or `TAURI_SIGNING_PRIVATE_KEY` committed or logged | Move to CI secrets; rotate if exposed |
| Linux-only deps assumed in CI on other OS (or the reverse) | Install per-OS prerequisites in the workflow |

## Review output format

One finding per line, `must-fix` then `consider`, grouped by file:

```text
must-fix · security · src-tauri/tauri.conf.json:18 · csp is null · set a strict csp and allow only needed origins
consider · build · src-tauri/Cargo.toml:21 · no release profile · add lto, codegen-units = 1, strip
```

State the reason, not only the rule. If nothing fails, say so in one line; never invent findings.

## Before you stop

Checks run with results: `cargo check` and `cargo clippy` in `src-tauri`, frontend lint, typecheck and build, and `tauri build` when feasible. What you could not verify (running app, other platforms, mobile targets, signing) is `Not verified`, with the reason.
