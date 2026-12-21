# Finish gate

Run over the diff before calling Tauri frontend work done. Each row is a pattern to read or grep for, and the fix.

| Detection | Fix |
|-----------|-----|
| `listen(`/`once(`/`onResized(`/`onCloseRequested(` with no stored unsubscribe called on cleanup | Keep the `UnlistenFn`, call it on unmount (handle the pending-promise case) |
| `invoke` in the render body, or in an effect without stable deps, or per keystroke | Call on mount or user action; debounce; or use TanStack Query |
| Response set into state with no stale guard after a prop change | Cancel flag or `AbortController`-style guard |
| String command names repeated across components | One typed `commands.ts` module |
| `invoke<T>` with `T` guessed, errors not caught | Mirror the Rust type; try/catch with an error state |
| `@tauri-apps/api/tauri`, `TAURI_PLATFORM`, `TAURI_DEBUG`, `envPrefix: ["TAURI_"]` | v2 paths (`api/core`), `TAURI_ENV_*` and `TAURI_ENV_` prefix |
| `devUrl` port differs from Vite `server.port`, or `strictPort` missing | Align and set `strictPort: true` |
| Vite `watch.ignored` lacks `**/src-tauri/**` | Add it |
| `navigator.bluetooth`, `showOpenFilePicker`, `window.confirm`, `alert` | Tauri plugin (dialog, fs, etc.) |
| `confirm(`/`LogicalSize`/`AppHandle` used without an import | Import from plugin-dialog, `@tauri-apps/api/dpi`, `tauri` |
| New window/titlebar call with no capability permission | Add the `core:window:allow-*` / `core:webview:*` permission for that window label |
| `data-tauri-drag-region` on buttons or missing on the title text | Move it to the bar and text, not controls |
| Duplicate window label opened twice | Look up with `getByLabel` / `get_webview_window`, focus it |
| CDN font, script or stylesheet | Bundle locally |
| `backdrop-filter`, `:has()`, `dvh`, container queries with no WebKit/`safari13` check | Test on both engines or add a fallback |
| One large route bundle for secondary windows or settings | `lazy()` / dynamic import per view |
| Next.js frontend with Server Actions, route handlers or image optimizer | Static export only; move logic to Rust commands |
| Secrets or tokens in `VITE_*`/`TAURI_ENV_*` vars or frontend code | Keep in Rust, expose a command |

## Review output format

One finding per line, `must-fix` then `consider`, grouped by file:

```text
must-fix · events · src/FileViewer.tsx:31 · listen() never unsubscribed · return () => unlisten.then(fn => fn())
consider · ipc · src/UserList.tsx:12 · fetch on every keystroke · debounce or use a query cache
```

State the reason, not only the rule. If nothing fails, say so in one line; never invent findings.

## Before you stop

Checks run with results: lint, typecheck, unit tests, frontend build (`vite build`). What you could not verify (running app, WebView2 vs WebKit rendering, capabilities at runtime) is `Not verified`, with the reason.
