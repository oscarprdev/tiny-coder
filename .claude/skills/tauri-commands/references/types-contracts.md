# Types, organization, permissions and tests

## Mirror Rust types in TypeScript

```rust
// src-tauri/src/models.rs
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")] // fields too, or createdAt arrives as created_at
pub struct User {
    pub id: i64,
    pub name: String,
    pub email: String,
    pub role: UserRole,
    pub created_at: String, // ISO 8601
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UserRole {
    Admin,
    Editor,
    Viewer,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateUserRequest {
    pub name: String,
    pub email: String,
    pub role: UserRole,
}
```

```typescript
// src/lib/commands.ts: the only file that knows command names
import { call } from "./errors";

export type UserRole = "admin" | "editor" | "viewer";

export interface User {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  createdAt: string;
}

export interface CreateUserRequest {
  name: string;
  email: string;
  role: UserRole;
}

export const listUsers = () => call<User[]>("list_users");
export const createUser = (request: CreateUserRequest) => call<User>("create_user", { request });
```

`rename_all` on the enum renames variants (`Admin` to `"admin"`); `rename_all` on the struct renames fields. Both are needed. A struct without it serializes snake_case fields and the TypeScript type silently lies.

### Serde to TypeScript table

| Rust | TypeScript | Notes |
|------|------------|-------|
| `String`, `bool`, `i32`, `f64` | `string`, `boolean`, `number` | |
| `i64` / `u64` | `number` | Above 2^53 JS loses precision: send big ids as `String` |
| `Option<T>` | `T \| null` (arguments may be omitted) | |
| `Vec<T>` | `T[]` | `Vec<u8>` is a number array; use `Response`/`Request` |
| `HashMap<String, T>` | `Record<string, T>` | |
| unit-variant enum | string union | With `rename_all` |
| enum with data | `#[serde(tag = "kind", content = "data")]` discriminated union | |
| dates | ISO 8601 `string` | `chrono` with the `serde` feature, formatted explicitly |
| `PathBuf` | `string` | Do not accept it as input from the webview |

Keep the types in lockstep. For many commands, generate TypeScript from Rust (`specta` / `tauri-specta`, or `ts-rs`) instead of hand-mirroring, after checking the generator supports the installed Tauri version; commit the generated file and fail CI on a diff.

## Organization

```text
src-tauri/src/
├── lib.rs               # builder, plugins, handler list
├── error.rs             # AppError, AppResult
├── models.rs            # serde types shared across commands
├── commands/
│   ├── mod.rs
│   ├── users.rs
│   ├── files.rs
│   └── settings.rs
└── services/            # plain Rust, no tauri types, unit-tested
    ├── user_service.rs
    └── ...
```

```rust
// commands/users.rs
use tauri::State;
use crate::{error::AppResult, models::{CreateUserRequest, User}, services::user_service, state::Db};

#[tauri::command]
pub async fn list_users(db: State<'_, Db>) -> AppResult<Vec<User>> {
    user_service::list(&db)
}

#[tauri::command]
pub async fn create_user(request: CreateUserRequest, db: State<'_, Db>) -> AppResult<User> {
    user_service::create(&db, request)
}
```

```rust
// lib.rs
mod commands;
mod error;
mod models;
mod services;

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            commands::users::list_users,
            commands::users::create_user,
            commands::files::open_text_file,
            commands::settings::get_settings,
            commands::settings::update_settings,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

- Commands in submodules are `pub` and registered by full path. A command defined directly in `lib.rs` cannot be `pub` (macro name clash), so move it into a module.
- Services take plain Rust arguments and return domain errors; the command maps and serializes. That keeps `cargo test` independent of Tauri.
- Split by feature, not by verb. A command doing three jobs becomes three commands plus a service function that composes them.

## Permissions for your own commands

By default every window can call every app command. For a multi-window app or any window that loads remote content, restrict them with an app manifest:

```rust
// src-tauri/build.rs
fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&["list_users", "create_user"]),
        ),
    )
    .unwrap();
}
```

Then grant `allow-list-users` and `allow-create-user` in the capability of the windows that need them. Every command the app exposes belongs in the list. Verify with a negative check that a window without the permission is rejected. Plugin commands are always gated by their plugin permissions.

Also check the caller inside sensitive commands: take a `WebviewWindow` and compare `window.label()`.

## Tests

Rust: test the services directly, no Tauri needed.

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_empty_query() {
        assert!(matches!(run_search("", 1, 20), Err(AppError::InvalidInput(_))));
    }
}
```

For the command wiring (argument names, serialization, registration) use Tauri's test utilities (the `test` feature and `tauri::test::mock_builder`); follow the official "Mock Tauri APIs" guide for the installed version.

Frontend: mock the IPC layer and assert on the contract.

```typescript
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, expect, it } from "vitest";
import { createUser } from "./commands";

afterEach(() => clearMocks());

it("sends the request under the `request` key", async () => {
  let seen: unknown;
  mockIPC((cmd, args) => {
    seen = { cmd, args };
    return { id: 1, name: "Ada", email: "ada@example.com", role: "admin", createdAt: "2026-01-01T00:00:00Z" };
  });
  await createUser({ name: "Ada", email: "ada@example.com", role: "admin" });
  expect(seen).toEqual({
    cmd: "create_user",
    args: { request: { name: "Ada", email: "ada@example.com", role: "admin" } },
  });
});
```

Add a test per error `kind` the UI branches on (`mockIPC` can throw an `AppError` object).
