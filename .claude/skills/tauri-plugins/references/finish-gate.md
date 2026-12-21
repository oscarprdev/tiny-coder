# Finish gate

Run over the diff before calling plugin work done. Each row is a pattern to read or grep for, and the fix.

| Detection | Fix |
|-----------|-----|
| Plugin crate added, `.plugin(...)` missing (or the reverse) | Complete crate, registration, permission and JS package |
| Plugin registered, no capability permission | Add the narrowest permission to the capability of the window that uses it |
| Capability JS call with no matching window label in `windows` | Add the window or a separate capability |
| `fs:allow-read`, `fs:allow-write`, `allow-*` or other invented ids | Real ids: `fs:allow-read-text-file`, `fs:allow-write-text-file`, etc. |
| `$HOME/**`, `**`, `fs:read-all`/`write-all` with no stated reason | Scope to `$APPDATA/**`, dialog-picked paths or the specific folder |
| `shell:allow-execute` with `"args": true` | Fixed args or a strict `validator` |
| Shell scope in `tauri.conf.json` instead of the capability file | Move to `shell:allow-execute`/`-spawn` entries |
| `shell.open` / `@tauri-apps/plugin-shell` `open` for URLs | `@tauri-apps/plugin-opener` `openUrl` |
| Webview-supplied URL opened or fetched without a scheme and host check | Allowlist scheme and host; scope `http` and `opener` |
| `http:default` with no URL scope | Add `allow` URLs |
| API token or secret in frontend code | Rust command and OS keychain; secret never in the bundle |
| `clipboard-manager:allow-read-text` granted but unused | Remove, keep write only |
| Dialog result used without a `null` check | Handle cancel |
| Updater plugin registered outside `#[cfg(desktop)]` | Gate it, and its crate by target |
| Updater with no `pubkey`, HTTP endpoint, or private key in the repo | `pubkey` in config, HTTPS endpoint, key in CI secrets only |
| `createUpdaterArtifacts` missing from `bundle` | Add it, build with `TAURI_SIGNING_PRIVATE_KEY` set |
| `import` inside an `if` block (updater snippet) | Imports at module top |
| Update installed with no user prompt or no error handling | `ask`, try/catch, restart only after install |
| Deep link handler that acts on any URL | Validate scheme, host, params; confirm destructive actions |
| Deep link without single-instance on desktop | Add single-instance with the `deep-link` feature, registered first |
| Deep link tested only in dev | Test an installed bundle (macOS needs one) |
| Custom plugin command missing from `build.rs` `COMMANDS` | Add it so `allow-`/`deny-` permissions exist |
| Custom plugin missing `links` in `Cargo.toml` | Add `links = "tauri-plugin-<name>"` |
| Plugin command with `.unwrap()` on a lock or input | Return a serializable error |
| Dangerous command in the plugin's `default` permission set | Remove it; consumers grant it by name |
| JS bindings calling a name without `plugin:<name>|` prefix | Use `plugin:myfeature|command` |
| Crate and npm package on different versions or majors | Align them |
| Unused plugin left in Cargo, package.json or capabilities | Remove all four parts |
| Plugin tested on one OS | Per-OS behavior differs (notifications, deep links, updater); list untested ones |

## Review output format

One finding per line, `must-fix` then `consider`, grouped by file:

```text
must-fix · permissions · src-tauri/capabilities/default.json:9 · fs:allow-read-text-file scope is $HOME/** · limit to $APPDATA/** or dialog-picked paths
consider · plugins · src-tauri/src/lib.rs:12 · updater registered without cfg(desktop) · gate it and the crate by target
```

State the reason, not only the rule. If nothing fails, say so in one line; never invent findings.

## Before you stop

Checks run with results: `cargo check` (the build validates permission ids against the schema), `cargo clippy`, frontend typecheck and tests. What you could not verify (the running app, a denied scope, a real update or deep link, other platforms) is `Not verified`, with the reason.
