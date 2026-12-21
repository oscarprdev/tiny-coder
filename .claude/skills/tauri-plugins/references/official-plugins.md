# Official plugins

Each section: Cargo crate and JS package named `tauri-plugin-<x>` and `@tauri-apps/plugin-<x>`, registered with `tauri_plugin_<x>::init()`. Permission identifiers come from the plugin docs.

## Filesystem (`fs`)

```typescript
import { readTextFile, writeTextFile, readDir, exists, mkdir } from "@tauri-apps/plugin-fs";
import { appDataDir, join } from "@tauri-apps/api/path";

const dataDir = await appDataDir();
const configPath = await join(dataDir, "config.json");

if (!(await exists(dataDir))) await mkdir(dataDir, { recursive: true });

const content = await readTextFile(configPath);
await writeTextFile(configPath, JSON.stringify({ theme: "dark" }));

for (const entry of await readDir(dataDir)) {
  console.log(entry.name, entry.isDirectory);
}
```

Permissions are per command: `fs:allow-read-text-file`, `-read-file`, `-read-dir`, `-write-text-file`, `-write-file`, `-exists`, `-mkdir`, `-stat`, `-remove`, `-rename`, `-copy-file`. Scope each to `$APPDATA/**` or the folders needed (see installing-permissions). `fs:default` is a small read-only baseline; check what it includes before relying on it. Wrap calls in try/catch: a denied scope and a missing file both reject.

## Dialog (`dialog`)

```typescript
import { open, save, message, ask, confirm } from "@tauri-apps/plugin-dialog";

const selected = await open({
  multiple: false,
  filters: [
    { name: "Images", extensions: ["png", "jpg", "gif"] },
    { name: "All Files", extensions: ["*"] },
  ],
});
if (selected) console.log("Selected:", selected); // null when cancelled

const savePath = await save({ defaultPath: "document.txt", filters: [{ name: "Text", extensions: ["txt"] }] });

await message("Operation complete!", { title: "Success", kind: "info" });

const confirmed = await confirm("Delete this item?", { title: "Confirm Deletion", kind: "warning" });
```

Permissions: `dialog:allow-open`, `-save`, `-message`, `-ask`, `-confirm`. Always handle `null` (cancel). Use these instead of `window.confirm` or `alert`.

## Shell (`shell`) and opener (`opener`)

Opening a URL or path is the **opener** plugin; `shell.open` is deprecated.

```typescript
import { openUrl, openPath, revealItemInDir } from "@tauri-apps/plugin-opener";

await openUrl("https://tauri.app");
await revealItemInDir(savedPath);
```

Permissions: `opener:default` (http, https, mailto, tel URLs) or `opener:allow-open-url` / `-open-path` / `-reveal-item-in-dir` with an explicit `allow` scope. Never pass a webview-supplied URL with a non-web scheme.

Running programs is `shell`, and the command scope lives in the capability file, not in `tauri.conf.json`:

```json
{
  "permissions": [
    {
      "identifier": "shell:allow-execute",
      "allow": [{ "name": "echo", "cmd": "echo", "args": [{ "validator": "^[\\w .-]{1,64}$" }] }]
    }
  ]
}
```

```typescript
import { Command } from "@tauri-apps/plugin-shell";

const output = await Command.create("echo", ["hello"]).execute(); // "echo" is the scope name, not the binary
console.log(output.stdout);

const cmd = Command.create("long-running-process");
cmd.on("close", (data) => console.log("Exited with code:", data.code));
cmd.stdout.on("data", (line) => console.log("stdout:", line));
cmd.stderr.on("data", (line) => console.error("stderr:", line));
const child = await cmd.spawn(); // needs shell:allow-spawn; keep `child` to kill() it
```

- Never `"args": true`; that lets the webview pass any arguments. Use fixed arrays or a strict `validator` regex.
- Sidecars: `bundle.externalBin` in `tauri.conf.json`, binary named with the target triple, `Command.sidecar("binaries/my-tool")`, scope with `"sidecar": true`.
- Running a command from Rust code you control with fixed arguments is fine (`std::process::Command`); the shell plugin exists to gate what the **webview** may launch. Never build a command line by concatenating webview input.

## HTTP (`http`)

```typescript
import { fetch } from "@tauri-apps/plugin-http";

const res = await fetch("https://api.example.com/data", { method: "GET" });
const data = await res.json();

const created = await fetch("https://api.example.com/items", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "New Item" }),
});
```

Scope allowed URLs in the capability (`http:default` with `"allow": [{ "url": "https://api.example.com/*" }]`). The plugin's `fetch` runs in Rust, so it is not subject to CORS; that is also why the URL scope matters. A bearer token typed into frontend code is visible to anyone; calls that need secrets belong in a Rust command (`reqwest`), with the secret in the OS keychain or a stronghold, never in the bundle.

## Notification (`notification`)

```typescript
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";

let granted = await isPermissionGranted();
if (!granted) granted = (await requestPermission()) === "granted";

if (granted) {
  sendNotification({ title: "Download Complete", body: "Your file has been downloaded." });
}
```

Permission: `notification:default`. Ask for OS permission at the moment it is useful, not at launch; handle denial by showing the message in-app.

## Clipboard (`clipboard-manager`)

```typescript
import { writeText, readText } from "@tauri-apps/plugin-clipboard-manager";

await writeText("Copied to clipboard!");
const text = await readText();
```

Permissions are separate: `clipboard-manager:allow-write-text` and `clipboard-manager:allow-read-text`. Grant read only if the app needs it; the clipboard often holds passwords.

## Store (`store`)

```typescript
import { load } from "@tauri-apps/plugin-store";

const store = await load("settings.json", { autoSave: true });
await store.set("theme", "dark");
const theme = await store.get<string>("theme");
```

Permissions `store:default`. Settings and small preferences go here; not secrets (use stronghold or the OS keychain) and not large data (use SQLite).
