# Files, drag and drop and databases

## Open and save files

```toml
tauri-plugin-dialog = "2"
tauri-plugin-fs = "2"
```

Register both: `.plugin(tauri_plugin_dialog::init()).plugin(tauri_plugin_fs::init())`.

### Preferred: dialog plus the fs plugin, scoped

Paths the user picks in the dialog are added to the fs scope for that session, so the app needs no broad permissions.

```json
// src-tauri/capabilities/files.json
{
  "identifier": "file-capability",
  "windows": ["main"],
  "permissions": [
    "dialog:allow-open",
    "dialog:allow-save",
    "fs:allow-read-text-file",
    "fs:allow-write-text-file",
    { "identifier": "fs:allow-read-text-file", "allow": [{ "path": "$APPDATA/**" }] },
    { "identifier": "fs:allow-write-text-file", "allow": [{ "path": "$APPDATA/**" }] }
  ]
}
```

Drop the two scoped entries when the app only touches dialog-picked files. `fs:allow-read` and `fs:allow-write` are not valid identifiers; the real ones are `fs:allow-read-text-file`, `-read-file`, `-read-dir`, `-write-text-file`, `-write-file`, `-exists`, `-stat`, `-remove`, `-rename`, `-copy-file`, `-create`. Deny entries override allow entries; deny secrets explicitly.

```typescript
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";

export async function openFile() {
  const path = await open({
    multiple: false,
    directory: false,
    filters: [
      { name: "Text", extensions: ["txt", "md"] },
      { name: "All Files", extensions: ["*"] },
    ],
  });
  if (!path) return null; // user cancelled
  return { path, content: await readTextFile(path) };
}

export async function saveFile(content: string) {
  const path = await save({ filters: [{ name: "Text", extensions: ["txt"] }], defaultPath: "untitled.txt" });
  if (!path) return null;
  await writeTextFile(path, content);
  return path;
}
```

### When Rust must do the work: pick the path in Rust

A command like `read_file(path: String)` that the webview calls with any string reads or writes anything the user can, bypassing every scope. If Rust has to touch the file (parsing, large files), let Rust show the dialog so the webview never supplies a path.

```rust
use tauri_plugin_dialog::DialogExt;

#[derive(serde::Serialize)]
struct OpenedFile { path: String, content: String }

#[tauri::command]
async fn open_text_file(app: tauri::AppHandle) -> Result<Option<OpenedFile>, String> {
    let Some(picked) = app.dialog().file().add_filter("Text", &["txt", "md"]).blocking_pick_file() else {
        return Ok(None); // cancelled
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    Ok(Some(OpenedFile { path: path.to_string_lossy().into_owned(), content }))
}
```

Run big reads in `tauri::async_runtime::spawn_blocking`. If a command must accept a path, canonicalize it and require it to start inside an allowed base directory (`app.path().app_data_dir()`, `document_dir()`); reject `..` and symlink escapes.

## Drag and drop

```rust
use tauri::{DragDropEvent, Emitter, Manager, WindowEvent};

.setup(|app| {
    let window = app.get_webview_window("main").ok_or("main window missing")?;
    let target = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
            let paths: Vec<String> = paths.iter().map(|p| p.to_string_lossy().into_owned()).collect();
            let _ = target.emit("files-dropped", paths);
        }
    });
    Ok(())
})
```

- The variants are `Enter`, `Over`, `Drop` and `Leave`; use `Enter`/`Leave` to highlight the drop zone.
- The webview can receive the same events directly: `getCurrentWebview().onDragDropEvent(...)` from `@tauri-apps/api/webview`. Prefer it when only the UI reacts.
- The window option `dragDropEnabled` (default true) makes Tauri handle drops natively and disables HTML5 drag and drop in the page on Windows. Set it `false` if the UI uses HTML5 DnD (sortable lists, in-page file inputs).
- Dropped paths are not added to the fs scope. Validate them and read through a scoped command.

## SQLite

Choose by who owns the data logic.

| Approach | Use when | Trade-off |
|----------|----------|-----------|
| `tauri-plugin-sql` | Simple CRUD, fast start, UI-driven queries | The webview can run any SQL its permissions allow; keep `sql:allow-execute` only if needed |
| `rusqlite` (or `sqlx`) in Rust | Business rules, transactions, validation, migrations in code | More Rust, but the webview only sees commands |

### Plugin (frontend-driven)

```toml
tauri-plugin-sql = { version = "2", features = ["sqlite"] }
```

```rust
use tauri_plugin_sql::{Migration, MigrationKind};

let migrations = vec![Migration {
    version: 1,
    description: "create_notes",
    sql: "CREATE TABLE notes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            content TEXT NOT NULL DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
          );",
    kind: MigrationKind::Up,
}];

tauri::Builder::default().plugin(
    tauri_plugin_sql::Builder::default()
        .add_migrations("sqlite:app.db", migrations)
        .build(),
)
```

Permissions: `sql:default` (load, select, close) and `sql:allow-execute` for writes.

```typescript
import Database from "@tauri-apps/plugin-sql";

const db = await Database.load("sqlite:app.db"); // lives in the app config dir; also runs migrations

const result = await db.execute("INSERT INTO notes (title, content) VALUES ($1, $2)", ["My Note", "Content"]);
console.log(result.lastInsertId);

const notes = await db.select<{ id: number; title: string; content: string }[]>(
  "SELECT id, title, content FROM notes ORDER BY updated_at DESC",
);

await db.execute("UPDATE notes SET content = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2", ["Updated", 1]);
await db.execute("DELETE FROM notes WHERE id = $1", [1]);
```

Always bind parameters (`$1`, `$2`); never build SQL by string concatenation. Schema changes are new migrations, never edits to old ones.

### rusqlite (Rust-driven)

```toml
rusqlite = { version = "0.44", features = ["bundled"] }   # check crates.io for the latest
serde = { version = "1", features = ["derive"] }
```

```rust
use rusqlite::Connection;
use std::sync::Mutex;
use tauri::{Manager, State};

#[derive(serde::Serialize)]
struct Note { id: i64, title: String, content: String }

struct AppState { db: Mutex<Connection> }

#[tauri::command]
async fn get_notes(state: State<'_, AppState>) -> Result<Vec<Note>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let mut stmt = db
        .prepare("SELECT id, title, content FROM notes ORDER BY id DESC")
        .map_err(|e| e.to_string())?;
    let notes = stmt
        .query_map([], |row| Ok(Note { id: row.get(0)?, title: row.get(1)?, content: row.get(2)? }))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(notes)
}

#[tauri::command]
async fn add_note(state: State<'_, AppState>, title: String, content: String) -> Result<i64, String> {
    if title.trim().is_empty() || title.len() > 200 {
        return Err("Title must be 1 to 200 characters".into());
    }
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.execute("INSERT INTO notes (title, content) VALUES (?1, ?2)", (&title, &content))
        .map_err(|e| e.to_string())?;
    Ok(db.last_insert_rowid())
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let db = Connection::open(dir.join("app.db"))?;
            db.execute_batch(
                "CREATE TABLE IF NOT EXISTS notes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    content TEXT NOT NULL DEFAULT ''
                 );",
            )?;
            app.manage(AppState { db: Mutex::new(db) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_notes, add_note])
        .run(tauri::generate_context!())
        .expect("error while running application");
}
```

- `Connection::open("app.db")` is relative to the working directory, which differs between dev, installed and launched-from-Finder apps. Always use the app data dir.
- A `Connection` is `Send` but not `Sync`: wrap it in `Mutex`. Never hold the guard across an `.await`. For many concurrent readers use a pool (`r2d2_sqlite`) or `sqlx`.
- Real apps use a migration table (`PRAGMA user_version` or `rusqlite_migration`), not `CREATE TABLE IF NOT EXISTS` forever.
- Validate inputs in the command; the webview is untrusted.
