# Updater and deep links

## Updater (`updater` + `process`)

Desktop only. Updates are signed; the app refuses anything that does not verify against its embedded public key.

### 1. Signing keys

```bash
npm run tauri signer generate -- -w ~/.tauri/myapp.key
```

The private key and its password never enter the repository, logs or the frontend. Back them up: losing the key means existing installs can never be updated. In CI they are secrets exposed as `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` for the build step only.

### 2. Config

```json
// src-tauri/tauri.conf.json
{
  "bundle": { "createUpdaterArtifacts": true },
  "plugins": {
    "updater": {
      "pubkey": "CONTENT OF THE .pub FILE",
      "endpoints": ["https://releases.myapp.com/{{target}}/{{arch}}/{{current_version}}"]
    }
  }
}
```

Endpoints are HTTPS. `{{target}}`, `{{arch}}` and `{{current_version}}` are filled in by the plugin. The endpoint answers 204 when there is no update, or JSON when there is:

```json
{
  "version": "1.0.1",
  "notes": "Release notes",
  "pub_date": "2026-01-01T00:00:00Z",
  "platforms": {
    "linux-x86_64": { "signature": "<content of the .sig file>", "url": "https://example.com/app.AppImage" },
    "windows-x86_64": { "signature": "<content of the .sig file>", "url": "https://example.com/app-setup.exe" },
    "darwin-aarch64": { "signature": "<content of the .sig file>", "url": "https://example.com/app.app.tar.gz" }
  }
}
```

A static JSON file works (GitHub releases + `tauri-action` generates `latest.json`).

### 3. Register (desktop only)

```rust
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

Capabilities: `"updater:default"`, `"process:allow-restart"`.

### 4. Check, ask, install, restart

```typescript
import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { ask } from "@tauri-apps/plugin-dialog";

export async function checkForUpdates() {
  try {
    const update = await check();
    if (!update) return;

    const yes = await ask(`Version ${update.version} is available. Install now?`, { title: "Update", kind: "info" });
    if (!yes) return;

    let total = 0;
    let done = 0;
    await update.downloadAndInstall((event) => {
      if (event.event === "Started") total = event.data.contentLength ?? 0;
      if (event.event === "Progress") done += event.data.chunkLength; // update a progress bar with done / total
    });
    await relaunch();
  } catch (e) {
    console.error("Update check failed", e); // offline or endpoint down must not break the app
  }
}
```

- Imports belong at the top of the module, never inside an `if` block.
- Do not install without telling the user; save state before `relaunch()`.
- Check on a schedule or from a menu item, not on every render.
- Test the whole path on a real build: signature mismatch, offline, and a lower-version endpoint answer.

## Deep links (`deep-link`)

Open the app from `myapp://path/to/resource`.

```json
// tauri.conf.json
{
  "plugins": {
    "deep-link": { "desktop": { "schemes": ["my-tauri-app"] } }
  }
}
```

```toml
# Cargo.toml: the single-instance plugin forwards the URL to the running app
tauri-plugin-single-instance = { version = "2", features = ["deep-link"] }
tauri-plugin-deep-link = "2"
```

```rust
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        // Register first
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // focus the main window; deep-link URLs arrive through the plugin
        }));
    }

    builder
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            // Installed bundles register schemes through the installer; dev and Linux need runtime registration
            #[cfg(any(target_os = "linux", all(debug_assertions, windows)))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                app.deep_link().register_all()?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

```typescript
import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link";

const startUrls = await getCurrent(); // URLs that launched the app
handle(startUrls ?? []);

const unlisten = await onOpenUrl((urls) => handle(urls)); // while running; call unlisten() on cleanup

function handle(urls: string[]) {
  for (const raw of urls) {
    const url = new URL(raw);
    if (url.protocol !== "my-tauri-app:") continue;
    // route only known hosts and validated parameters
  }
}
```

Capabilities: `"core:event:default"`, `"deep-link:default"`.

Treat every deep link as untrusted input: any website or local user can trigger one. Check the scheme, accept only known hosts or paths, parse and validate parameters, and never run an action (delete, pay, install, open a path) just because a link asked for it. On macOS the scheme only works from an installed `.app`, so test with a bundle. iOS and Android use associated domains and app links configured per platform in the plugin docs.
