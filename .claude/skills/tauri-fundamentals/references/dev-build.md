# Development, build and debugging

Use `npm run tauri ...` (or the project's package manager) when `@tauri-apps/cli` is a dev dependency, or `cargo tauri ...` when `tauri-cli` is installed with Cargo.

## Run in development

```bash
npm run tauri dev
cargo tauri dev
```

What happens: starts the frontend dev server (`beforeDevCommand`), compiles the Rust backend, opens the window on `devUrl`, recompiles on Rust changes, hot-reloads the frontend through Vite HMR. Rust changes restart the app; frontend changes do not.

Useful flags: `--release` (optimized Rust in dev), `--no-watch`, `--no-dev-server-wait`, `-c <file>` for an alternate config. `--port` and `--host` set the built-in static dev server, not your framework's server: change the framework's port in its own config and in `devUrl`.

First compile is slow (minutes); later ones are incremental. Do not start a second `tauri dev` while one runs: it locks the Cargo target dir.

## Build for production

```bash
npm run tauri build
cargo tauri build --bundles deb,appimage   # Linux
cargo tauri build --bundles msi,nsis       # Windows
cargo tauri build --bundles dmg,app        # macOS
cargo tauri build --debug                  # release bundle with debug info
cargo tauri build --target universal-apple-darwin   # macOS Intel + Apple Silicon
```

Always test with a release build before benchmarking or shipping. Debug builds are dramatically slower and larger.

| Platform | Bundles | Notes |
|----------|---------|-------|
| Windows | MSI, NSIS (EXE) | MSI builds only on Windows; WebView2 bootstrapper configurable in `bundle.windows.webviewInstallMode` |
| macOS | `.app`, DMG | Universal needs both Rust targets (`rustup target add aarch64-apple-darwin x86_64-apple-darwin`); distribution needs signing and notarization |
| Linux | AppImage, deb, rpm | WebKitGTK required at runtime; build on the oldest distro you support |
| iOS | `.ipa` | `tauri ios init`, then `tauri ios build`; macOS and Xcode only |
| Android | `.apk`, `.aab` | `tauri android init`, then `tauri android build`; needs Android Studio, SDK, NDK, `JAVA_HOME` |

Cross-compiling desktop installers between OSes is not supported out of the box; build each platform in CI on its own runner (the official `tauri-action` GitHub Action does this). Mobile dev: `tauri android dev`, `tauri ios dev`, with `TAURI_DEV_HOST` set by the CLI so the dev server must listen on it.

## Icons

```bash
# Generate every size and format from one square PNG (1024x1024 recommended)
cargo tauri icon src-tauri/icons/app-icon.png
```

Commit the output of `icons/`; `bundle.icon` must list the files that exist.

## Debugging

- Webview devtools in dev: right-click Inspect, `Cmd+Option+I` (macOS), `Ctrl+Shift+I` or `F12` (Windows, Linux). In release they need the `devtools` Cargo feature on `tauri`; enable it only for a debug build, not for shipping.
- Rust logs: `println!`/`dbg!` print to the terminal that ran `tauri dev`. For `log` macros add `tauri-plugin-log` (it can also forward to the webview console), or set a logger such as `env_logger` and run `RUST_LOG=debug cargo tauri dev`. Without a logger, `RUST_LOG` prints nothing.
- Backtraces: `RUST_BACKTRACE=1`.
- A command that never resolves usually panicked or deadlocked: check the terminal first, then whether a sync command created a window.
- `cargo tauri build --debug` keeps symbols for a profiler or debugger on a packaged build.
- Black or blank window in dev: `devUrl` mismatch, dev server not ready, or CSP blocking; check the devtools console and terminal.
