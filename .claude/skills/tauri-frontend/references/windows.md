# Window management

Each window has a unique `label`. Windows are created from Rust or from the frontend; control and messaging go through `@tauri-apps/api/webviewWindow`.

## Create from Rust

```rust
use tauri::{AppHandle, WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
async fn open_settings(app: AppHandle) -> Result<(), String> {
    WebviewWindowBuilder::new(&app, "settings", WebviewUrl::App("settings.html".into()))
        .title("Settings")
        .inner_size(600.0, 400.0)
        .resizable(false)
        .center()
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}
```

Make window-creating commands `async`: a sync command can deadlock the main thread on Windows. Check `app.get_webview_window("settings")` first and focus it instead of opening a duplicate (a duplicate label fails).

## Create from the frontend

```typescript
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";

const settings = new WebviewWindow("settings", {
  url: "/settings", // a route or an HTML entry; MPA setups use "settings.html"
  title: "Settings",
  width: 600,
  height: 400,
  resizable: false,
  center: true,
});

settings.once("tauri://created", () => console.log("Settings window created"));
settings.once("tauri://error", (e) => console.error("Failed to create window:", e));
```

Needs `core:webview:allow-create-webview-window` in a capability. Windows opened in a SPA load the same bundle, so the route must render standalone (no dependency on the main window's state; share state through events or Rust).

## Control a window

```typescript
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { confirm } from "@tauri-apps/plugin-dialog";

const appWindow = getCurrentWebviewWindow();

await appWindow.minimize();
await appWindow.toggleMaximize();
await appWindow.setTitle("New Title");
await appWindow.setSize(new LogicalSize(800, 600));
await appWindow.setPosition(new LogicalPosition(100, 100));
await appWindow.setFullscreen(true);
await appWindow.setAlwaysOnTop(true);

const unlistenResize = await appWindow.onResized(({ payload: size }) => {
  console.log(`Window resized to ${size.width}x${size.height}`);
});

const unlistenClose = await appWindow.onCloseRequested(async (event) => {
  const confirmed = await confirm("Close without saving?", { title: "Unsaved changes", kind: "warning" });
  if (!confirmed) event.preventDefault();
});
```

- `confirm` comes from `@tauri-apps/plugin-dialog`, not the browser (the native one is unreliable in the webview). Install and register the plugin on both sides.
- `onResized`, `onCloseRequested`, `onMoved` return unsubscribe functions; keep and call them on cleanup.
- Use `LogicalSize` for CSS-pixel sizing; `PhysicalSize` ignores scale factor.
- Permissions are per call: `core:window:allow-minimize`, `-toggle-maximize`, `-close`, `-set-title`, `-set-size`, `-set-position`, `-set-fullscreen`, `-set-always-on-top`, `-start-dragging`. `core:window:default` covers read-only getters only. A `capabilities/*.json` entry lists the window labels it applies to; a new window label needs a capability too.

## Multi-window communication

```typescript
// Window A: emit to a specific window
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";

const target = await WebviewWindow.getByLabel("settings"); // async in v2
if (target) await target.emit("update-config", { theme: "dark" });

// Window B: listen on itself
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

const unlisten = await getCurrentWebviewWindow().listen<{ theme: string }>("update-config", (event) => {
  applyTheme(event.payload.theme);
});
// call unlisten() on cleanup
```

Broadcast to every window from Rust: `app.emit("global-event", payload)?`. For state both windows read, keep the source of truth in Rust (managed state) and emit a change event; each window re-fetches or applies the payload.
