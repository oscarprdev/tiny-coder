---
name: tauri-fundamentals
description: "Trigger: Tauri 2, tauri.conf.json, src-tauri, cargo tauri dev, tauri build, create-tauri-app, capabilities, bundle, release profile. Set up, run and ship Tauri 2.0 desktop and mobile apps."
license: Apache-2.0
metadata:
  author: "oscarprdev"
  version: "1.0"
---

## Activation Contract

Load when creating, configuring, running, building or debugging a Tauri 2.0 app: prerequisites, project layout, `tauri.conf.json`, Rust entry point, Cargo profile, icons, bundles, mobile targets. Webview UI, Vite, `invoke` usage and windows from JS belong to `tauri-frontend`. A project skill wins on its own conventions.

## Hard Rules

- Tauri is not Electron: the frontend is a pure webview with no Node.js APIs. System access goes through Rust commands or plugins.
- Respect the split. Business logic, data processing, file I/O and anything heavy live in Rust commands; the frontend only presents and reacts.
- Permissions are capabilities in `src-tauri/capabilities/`. Grant the narrowest permission per window label; never blanket-allow.
- Set a real CSP in `app.security.csp`. Never `null`, never `*`.
- Benchmark and ship only `--release` builds. Debug builds are dramatically slower.
- Test every target platform early: WebView2 (Windows), WebKit (macOS), WebKitGTK (Linux) render differently.
- Check installed versions first (`tauri`, `tauri-build`, `@tauri-apps/cli`, plugins); use the v2 API and config layout, never v1 (`tauri.allowlist`, `@tauri-apps/api/tauri`).
- Never print or commit signing keys, certificates or updater private keys.

## Decision Gates

| Task | Read |
|------|------|
| Prerequisites, scaffold, folder layout, `tauri.conf.json` | [setup-config](references/setup-config.md) |
| `tauri dev`, `tauri build`, bundles, mobile, icons, debugging | [dev-build](references/dev-build.md) |
| `lib.rs`, commands, plugins, Cargo profile, platform detection | [rust-entry](references/rust-entry.md) |
| Pre-ship check or review | [finish-gate](references/finish-gate.md) |

## Execution Steps

1. Recon: OS, `rustc --version`, Node version, `src-tauri/Cargo.toml`, `tauri.conf.json`, `capabilities/`, target platforms.
2. Decide where each piece of logic lives (Rust command, plugin or frontend) before writing code.
3. Build with the owning reference; add the capability for every command or plugin you expose.
4. Run [finish-gate](references/finish-gate.md), then `cargo check`/`cargo clippy` and the frontend checks. Start `tauri dev` only if the project allows it.
5. Report per the Output Contract.

## Output Contract

Return files changed, versions relied on, commands and plugins added with their capabilities, target platforms covered or untested, checks run with results, and `Not verified` items.

## References

All files live in `references/`, one per gate row above.
