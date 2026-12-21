---
name: tauri-plugins
description: "Trigger: Tauri plugin, tauri-plugin-*, capabilities, permissions, scope, plugin-fs, plugin-shell, plugin-http, updater, deep link, custom plugin. Install, permission, use and build Tauri 2.0 plugins."
license: Apache-2.0
metadata:
  author: "oscarprdev"
  version: "1.0"
---

## Activation Contract

Load when adding, configuring, auditing or writing a Tauri 2.0 plugin: official plugins (fs, dialog, shell, opener, http, notification, clipboard, store, updater, deep link), community plugins, capability permissions and scopes, desktop-only registration, or a custom plugin crate with its JS bindings. App commands are in `tauri-commands`, tray, single instance and database patterns in `tauri-patterns`, setup and build in `tauri-fundamentals`. A project skill wins on its own conventions.

## Hard Rules

- Tauri's core is minimal on purpose. Add only the capability the feature needs, and only the plugins that provide it.
- Prefer a maintained official plugin over a custom command that reimplements it. Check the community ecosystem before writing a plugin.
- A plugin has up to four parts and all must match: the Cargo crate (with features), `.plugin(...)` on the builder, a capability permission, and the JS package when the webview calls it. A plugin with no permission does nothing, with no error until runtime.
- Least privilege: the narrowest permission, scoped to the narrowest paths, URLs or commands, on the narrowest window labels. No broad permission sets or `**` scopes without a stated reason.
- Never trust the webview: do not grant shell `args: true`, wide fs scopes or `http` to any host. Secrets and signing keys stay in Rust and CI.
- Desktop-only plugins (updater, single-instance, global-shortcut, autostart, window-state) are registered behind `#[cfg(desktop)]`.
- Use the real permission identifiers from the plugin's docs or `gen/schemas`. Invented ones (`fs:allow-read`, `allow-*`) are bugs.
- Keep each plugin's Rust crate and JS package on the same Tauri major and aligned versions. Review any dependency a CLI command adds.

## Decision Gates

| Task | Read |
|------|------|
| Install, register, capabilities, scopes, audit, desktop vs mobile | [installing-permissions](references/installing-permissions.md) |
| fs, dialog, shell, opener, http, notification, clipboard, store | [official-plugins](references/official-plugins.md) |
| Updater, deep links, process restart | [updater-deeplink](references/updater-deeplink.md) |
| Writing a custom plugin | [custom-plugin](references/custom-plugin.md) |
| Pre-ship check or review | [finish-gate](references/finish-gate.md) |

## Execution Steps

1. Recon: Tauri version, plugins in `Cargo.toml`, `package.json` and `lib.rs`, `capabilities/*.json`, window labels, target platforms.
2. Decide plugin, community plugin or custom code. Official first.
3. Install all parts (the `tauri add <plugin>` CLI does crate, JS package and registration; review its diff).
4. Add the narrowest permissions and scopes; build once so `gen/schemas` validates identifiers.
5. Use the plugin from the webview or Rust with error handling for cancel, denied and offline.
6. Run [finish-gate](references/finish-gate.md), then `cargo check`, `cargo clippy` and the frontend checks.
7. Report per the Output Contract.

## Output Contract

Return plugins added with versions, the capability file changes (permission, scope, window), desktop/mobile gating, config keys added, files changed, checks run, and `Not verified` items (running app, per-OS behavior, signing, real update or deep link).

## References

All files live in `references/`, one per gate row above.
