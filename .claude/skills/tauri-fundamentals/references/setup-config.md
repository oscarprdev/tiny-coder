# Setup and configuration

Tauri uses the OS webview (WebView2, WebKit) plus a Rust backend. Binaries are typically 5 to 10 MB against 150+ MB for Electron, with much lower memory. The cost: handle webview differences and write backend logic in Rust.

## Prerequisites

Rust via rustup and Node.js 18+ (use the version the project pins).

```bash
# macOS: Xcode command line tools (Xcode itself for iOS)
xcode-select --install

# Ubuntu/Debian
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev

# Windows: install Rust from https://rustup.rs and the MSVC C++ build tools.
# WebView2 ships with Windows 11; the installer bootstraps it on older systems.
```

Run installs only with the user's go-ahead. Other distros and mobile toolchains (Android Studio, NDK, Xcode) are covered in the official prerequisites page.

## Create a project

```bash
npm create tauri-app@latest my-app     # recommended
# or
cargo install create-tauri-app --locked && cargo create-tauri-app my-app
```

The scaffolder asks for the frontend (React, Vue, Svelte, Solid, Vanilla, with TypeScript variants) and the package manager. In an existing frontend, run `npm i -D @tauri-apps/cli@latest && npx tauri init`.

## Layout

```text
my-app/
├── src-tauri/
│   ├── Cargo.toml          # Rust dependencies and release profile
│   ├── build.rs            # calls tauri_build::build()
│   ├── tauri.conf.json     # app configuration
│   ├── capabilities/       # permission sets per window
│   │   └── default.json
│   ├── src/
│   │   ├── main.rs         # thin entry: calls the library's run()
│   │   └── lib.rs          # builder, commands, plugins
│   ├── icons/
│   └── gen/                # generated platform code; do not hand-edit
├── src/                    # frontend
├── package.json
└── vite.config.ts
```

Commit `gen/schemas` if the project does, ignore the rest of `gen/` and `target/`.

## tauri.conf.json

```json
{
  "$schema": "https://raw.githubusercontent.com/tauri-apps/tauri/dev/crates/tauri-cli/schema.json",
  "productName": "My App",
  "version": "0.1.0",
  "identifier": "com.mycompany.myapp",
  "build": {
    "beforeDevCommand": "npm run dev",
    "devUrl": "http://localhost:5173",
    "beforeBuildCommand": "npm run build",
    "frontendDist": "../dist"
  },
  "app": {
    "windows": [
      { "label": "main", "title": "My App", "width": 1024, "height": 768, "resizable": true, "fullscreen": false }
    ],
    "security": {
      "csp": "default-src 'self'; connect-src ipc: http://ipc.localhost; img-src 'self' asset: http://asset.localhost"
    }
  },
  "bundle": {
    "active": true,
    "targets": "all",
    "icon": [
      "icons/32x32.png",
      "icons/128x128.png",
      "icons/128x128@2x.png",
      "icons/icon.icns",
      "icons/icon.ico"
    ]
  }
}
```

Rules:

- `identifier` is reverse-DNS, unique, final: changing it later breaks app data paths and updates. Do not end it in `.app`.
- `devUrl` matches the Vite `server.port` with `strictPort`; `frontendDist` is the frontend build output, relative to `src-tauri`.
- Use your package manager in the `before*Command` fields.
- CSP: start strict (`default-src 'self'`) and open only what the app needs. The IPC channel needs `connect-src ipc: http://ipc.localhost` once `default-src` restricts connections. Tauri injects nonces and hashes for its own scripts and styles. Add remote origins one by one, never `*`. A CSP of `null` is a finding.
- Capabilities live in `src-tauri/capabilities/*.json`, each listing `windows` and `permissions`. Every command exposed to the frontend through a plugin or custom permission is listed there; a missing permission fails at runtime with a clear "not allowed" error.
- Platform overrides go in `tauri.<platform>.conf.json` (`tauri.windows.conf.json`, `tauri.macos.conf.json`, `tauri.linux.conf.json`) and merge over the base file.
