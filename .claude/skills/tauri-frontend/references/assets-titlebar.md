# Assets and custom titlebar

## Frontend assets

Vite handles static imports and hashes them; no Tauri setup needed.

```text
src/assets/
├── images/logo.png
└── fonts/inter.woff2
```

```tsx
import logo from "./assets/images/logo.png";

export function App() {
  return <img src={logo} alt="Logo" />;
}
```

Fonts load through `@font-face` pointing at the bundled file. Do not load fonts or scripts from a CDN: the app must work offline, and the CSP blocks it by default.

## Bundled resources (read from Rust)

For files the app reads at runtime that are not part of the bundle (data, templates, sidecar inputs):

```json
// src-tauri/tauri.conf.json
{ "bundle": { "resources": ["resources/*"] } }
```

```rust
use tauri::{AppHandle, Manager};

#[tauri::command]
async fn load_resource(app: AppHandle) -> Result<String, String> {
    let path = app
        .path()
        .resolve("resources/data.json", tauri::path::BaseDirectory::Resource)
        .map_err(|e| e.to_string())?;
    std::fs::read_to_string(path).map_err(|e| e.to_string())
}
```

Never build paths from frontend strings without validating them against an allowed directory. To show a bundled file in the webview, use `convertFileSrc` with the asset protocol and a narrow scope, not a wide-open one.

## Custom titlebar (frameless window)

```json
// src-tauri/tauri.conf.json
{ "app": { "windows": [{ "decorations": false, "width": 1024, "height": 768 }] } }
```

```json
// src-tauri/capabilities/default.json
{
  "identifier": "main-capability",
  "windows": ["main"],
  "permissions": [
    "core:window:default",
    "core:window:allow-close",
    "core:window:allow-minimize",
    "core:window:allow-toggle-maximize",
    "core:window:allow-start-dragging"
  ]
}
```

```tsx
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

const appWindow = getCurrentWebviewWindow();

export function Titlebar() {
  return (
    <div data-tauri-drag-region className="titlebar">
      <span data-tauri-drag-region>My App</span>
      <div className="titlebar-buttons">
        <button aria-label="Minimize" onClick={() => appWindow.minimize()}>&#x2013;</button>
        <button aria-label="Maximize" onClick={() => appWindow.toggleMaximize()}>&#x25A1;</button>
        <button aria-label="Close" onClick={() => appWindow.close()}>&#x2715;</button>
      </div>
    </div>
  );
}
```

```css
.titlebar {
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 12px;
  background: #1a1a2e;
  color: white;
  user-select: none;
}

.titlebar-buttons button {
  background: transparent;
  border: none;
  color: white;
  width: 36px;
  height: 36px;
  cursor: pointer;
}

.titlebar-buttons button:hover {
  background: rgba(255, 255, 255, 0.1);
}
```

Rules:

- `data-tauri-drag-region` only drags the element it sits on, not its children. Put it on the text span too, never on the buttons.
- Without `core:window:allow-start-dragging` the bar does not drag, silently.
- A frameless window loses native resize edges, snap layouts and traffic lights on some platforms. On macOS prefer `titleBarStyle: "Overlay"` with `hiddenTitle: true` to keep native controls; reserve left padding for them.
- Color the bar with the app's theme tokens instead of fixed hex when the app has light and dark modes.
- Icon buttons need `aria-label`; keep hit targets at least 36px tall.
