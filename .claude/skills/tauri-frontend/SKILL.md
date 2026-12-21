---
name: tauri-frontend
description: "Trigger: Tauri 2, webview UI, Vite with Tauri, invoke, listen, WebviewWindow, multi-window, custom titlebar, frameless window. Integrate React, Vue or Svelte frontends with Tauri 2.0."
license: Apache-2.0
metadata:
  author: "oscarprdev"
  version: "1.0"
---

## Activation Contract

Load when building or reviewing the frontend side of a Tauri 2.0 app: Vite setup, calling Rust commands, listening to backend events, window creation and control, bundled assets, custom titlebars. Rust command design and security scopes belong to the backend; a project skill wins on its own conventions.

## Hard Rules

- The frontend is a system webview, not a bundled browser: WebView2 on Windows, WebKit on macOS and Linux. CSS and JS must work in both engines, not only Chrome.
- Vite is the build tool. The framework (React, Vue, Svelte, Solid) is free; it talks to Rust only through `invoke` and events.
- No browser-only APIs without a check (`navigator.bluetooth`, `window.showOpenFilePicker`); use a Tauri plugin instead.
- Every `listen()` is paired with its unsubscribe on unmount. A leaked listener is a memory leak and duplicate handlers.
- No `invoke` in a render loop or an unguarded effect: call on user action or mount, debounce input-driven calls.
- Every window, drag, minimize or close call from JS needs a capability permission; add it with the feature.
- Keep startup light: code-split and lazy-load secondary views. The bundle is local, but webview memory and startup time still count.
- Check installed versions (`@tauri-apps/api`, `tauri`, plugins) first; use the v2 API, never `@tauri-apps/api/tauri` or `TAURI_PLATFORM`.

## Decision Gates

| Task | Read |
|------|------|
| Vite config, dev server, build targets, env vars | [vite-config](references/vite-config.md) |
| `invoke`, events, hooks, React, Vue, Svelte | [framework-integration](references/framework-integration.md) |
| Opening, controlling or messaging windows | [windows](references/windows.md) |
| Static assets, bundled resources, frameless titlebar | [assets-titlebar](references/assets-titlebar.md) |
| Pre-ship check or review | [finish-gate](references/finish-gate.md) |

## Execution Steps

1. Recon: Tauri and plugin versions, framework, `tauri.conf.json` (`devUrl`, `frontendDist`, windows), `src-tauri/capabilities/`.
2. Match the owning reference; reuse existing hooks, wrappers and window labels.
3. Wrap `invoke` in typed helpers or a hook; handle loading, error and cleanup.
4. Add the capability permissions the new calls need.
5. Run [finish-gate](references/finish-gate.md), then the project's checks (lint, typecheck, test, build). Run the app only if the project allows it.
6. Report per the Output Contract.

## Output Contract

Return files changed, Tauri and framework versions relied on, commands and events used, capabilities added, platforms not tested (WebView2 vs WebKit), checks run, and `Not verified` items.

## References

All files live in `references/`, one per gate row above.
