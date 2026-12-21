# Installing plugins, capabilities and permissions

Plugins encapsulate one system capability (files, HTTP, notifications) behind a permission boundary. The core stays small, binaries stay small, and the attack surface stays narrow because you opt in.

## Install

```bash
# CLI: adds the crate, the JS package and the registration line; read the diff afterwards
npm run tauri add fs

# Manual equivalent
cargo add tauri-plugin-fs          # in src-tauri
npm install @tauri-apps/plugin-fs  # use the project's package manager
```

```rust
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

Rules:

- Register only plugins that are used. Remove the crate, the JS package, the registration and the permissions together when dropping one.
- The JS package is needed only when the webview calls the plugin. A plugin used from Rust (`app.dialog()`, `app.notification()`) needs only the crate and, if its commands are never called from JS, no permission.
- Keep the crate and the npm package on matching versions; a mismatch fails at runtime with a protocol error.
- Plugin config goes under `plugins.<name>` in `tauri.conf.json` (updater, deep-link, shell sidecars). Capabilities and scopes go in `src-tauri/capabilities/`.

## Capabilities

A capability file grants permissions to a list of windows. Plugin commands the capability does not grant are denied.

```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "default",
  "description": "Default capability for the main window",
  "windows": ["main"],
  "permissions": [
    "core:default",
    "dialog:allow-open",
    "dialog:allow-save",
    "fs:allow-read-text-file",
    "fs:allow-write-text-file",
    "opener:default",
    "notification:default"
  ]
}
```

- `identifier`s are unique; keep one capability per window or role (`main`, `settings`, `admin`), not one file granting everything everywhere.
- Platform-specific capabilities add `"platforms": ["linux", "macOS", "windows"]` (or `iOS`, `android`).
- The identifier format is `plugin:permission-name`. Valid names come from the plugin's docs and the generated schema (`gen/schemas/*-schema.json`, which also powers editor autocomplete). There is no `allow-*` wildcard: an invented identifier fails the build.
- `core:default` covers the core's own basic APIs; core window/webview/event actions need their own `core:window:allow-*` permissions.
- Broad bundles exist (`fs:read-all`, `fs:write-all`, `fs:allow-home-read-recursive`, `shell:default`). Use one only deliberately and write down why.
- Remote content (windows that load a URL) needs `remote.urls` in the capability and an extra review: it should get almost nothing.

## Scoped permissions

A scope narrows what an allowed command may touch. `deny` always beats `allow`.

```json
{
  "permissions": [
    {
      "identifier": "fs:allow-read-text-file",
      "allow": [{ "path": "$APPDATA/**" }, { "path": "$DOCUMENT/**" }]
    },
    {
      "identifier": "fs:allow-write-text-file",
      "allow": [{ "path": "$APPDATA/**" }],
      "deny": [{ "path": "$APPDATA/secrets/**" }]
    },
    {
      "identifier": "http:default",
      "allow": [{ "url": "https://api.example.com/*" }]
    }
  ]
}
```

- Path variables: `$APPDATA`, `$APPCONFIG`, `$APPLOCALDATA`, `$APPCACHE`, `$APPLOG`, `$DOCUMENT`, `$DOWNLOAD`, `$HOME`, `$TEMP`, `$RESOURCE`, and others. `*` matches one level, `**` recursive.
- Paths chosen by the user in the dialog plugin are added to the fs scope for the session, so dialog-driven apps need no wide static scope.
- A scope on a permission applies only to that permission entry; repeat it per permission you scope.
- Test the denial: a read outside the scope must fail.

## Official plugin catalog

| Plugin | Use | Platforms |
|--------|-----|-----------|
| `fs`, `dialog`, `opener`, `notification`, `clipboard-manager`, `http`, `os`, `process`, `log`, `store`, `sql`, `upload`, `websocket`, `deep-link`, `stronghold`, `positioner` | App capabilities | desktop and mobile unless a feature says otherwise |
| `updater`, `single-instance`, `global-shortcut`, `autostart`, `window-state`, `cli` | Desktop integration | desktop only: `#[cfg(desktop)]` |
| `biometric`, `barcode-scanner`, `nfc`, `haptics` | Device features | mobile only |
| `shell` | Spawn commands and sidecars from the webview | `open` is deprecated in favor of `opener` |

Use `store` for settings and small key-value persistence (not `localStorage`), `log` for structured logs (it can forward to the webview console), `window-state` to restore size and position, `os` for platform detection.

## Desktop-only registration

```rust
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| { /* focus window */ }))
            .plugin(tauri_plugin_window_state::Builder::default().build());
    }

    builder
        .setup(|app| {
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

Put the crates in `[target.'cfg(not(any(target_os = "android", target_os = "ios")))'.dependencies]` so mobile builds do not compile them. Single-instance registers first.

## Auditing a plugin (especially community ones)

- Prefer `tauri-apps/plugins-workspace`. For a community crate check: maintained for the same Tauri major, recent release, source readable, small dependency tree, ships a `permissions/` directory (a plugin without permissions cannot be gated), no `build.rs` network access, no unexpected `unsafe`.
- `cargo tree -p <crate>` and `cargo audit` before adding; `npm audit` for the JS side.
- Read its commands: what can the webview ask it to do, and with what arguments?
- A plugin that exposes a "run anything" command is a shell by another name; scope it like one.
