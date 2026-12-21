# Vite configuration for Tauri 2

Tauri's toolchain is built around Vite (fast HMR and rebuilds). Pick any framework plugin.

## Standard config

```typescript
// vite.config.ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const host = process.env.TAURI_DEV_HOST; // set by `tauri dev` for mobile targets

export default defineConfig({
  plugins: [react()],

  // Prevent Vite from hiding Rust errors
  clearScreen: false,

  server: {
    port: 5173, // must match devUrl in tauri.conf.json
    strictPort: true, // fail instead of picking another port
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: {
      // Never rebuild the frontend when Rust files change
      ignored: ["**/src-tauri/**"],
    },
  },

  // Expose TAURI_ENV_* (platform, arch, debug…) next to VITE_*
  envPrefix: ["VITE_", "TAURI_ENV_"],

  build: {
    // WebView2 is Chromium-based; WebKit on macOS and Linux
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari13",
    // Readable output for debug builds
    minify: !process.env.TAURI_ENV_DEBUG ? "esbuild" : false,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
});
```

```json
// src-tauri/tauri.conf.json
{
  "build": {
    "beforeDevCommand": "npm run dev",
    "beforeBuildCommand": "npm run build",
    "devUrl": "http://localhost:5173",
    "frontendDist": "../dist"
  }
}
```

Use the project's package manager in the two commands (`pnpm dev`, `pnpm build`).

## Rules

- `port`, `strictPort` and `devUrl` agree, or `tauri dev` loads a blank window.
- Env prefix is `TAURI_ENV_*` on Tauri 2. The `TAURI_` prefix, `TAURI_PLATFORM` and `TAURI_DEBUG` are Tauri 1; do not expose a bare `TAURI_` prefix, it can leak signing keys.
- `build.target` is the lowest engine you support. Newer syntax than the target is transpiled; newer web APIs are not polyfilled.
- A static export is required for production: no server runtime in the webview. With Next.js use `output: "export"`, no Server Actions, no route handlers, no image optimization (`images.unoptimized`).
- Scaffold with `npm create tauri-app@latest my-app -- --template react-ts` (templates: react, vue, svelte, solid, vanilla, with `-ts` variants). Pin the framework plugin and `@tauri-apps/cli` to the installed Tauri major.

## Cross-webview checks

- Test CSS on WebKit and WebView2: `backdrop-filter`, `:has()`, container queries, `100dvh`, `scrollbar-*`, `gap` on older WebKit, form control rendering, font smoothing.
- Prefer feature queries (`@supports`) over browser sniffing; keep `-webkit-` prefixes where `safari13` needs them.
- Scrollbars, `<select>`, date inputs and `user-select` differ per engine; set them explicitly.
- Replace browser file, clipboard and notification APIs with `@tauri-apps/plugin-dialog`, `-fs`, `-clipboard-manager`, `-notification`.
