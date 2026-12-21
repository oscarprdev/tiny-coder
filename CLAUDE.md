# Tiny Coder

A tiny agentic coding desktop app for macOS. Left sidebar: projects and their threads. Center: the thread's chat. Right panel: branch, changes diff, files viewer and terminal. Chat replies come from the user's local Claude Code (their own subscription).

## Stack

- Tauri 2 (Rust backend in `src-tauri/`), macOS first (WebKit webview).
- React 19 + TypeScript + Vite 8, pnpm.
- State: zustand stores in `src/store/`. Icons: `lucide-react`. Terminal: `@xterm/xterm` + `portable-pty`.
- Plain CSS with tokens in `src/styles/app.css`. No Tailwind, no component library.

## Commands

```bash
pnpm install
pnpm tauri dev          # run the app
pnpm typecheck          # tsc --noEmit
pnpm build              # typecheck + vite build
cd src-tauri && cargo clippy
pnpm tauri build        # release bundle (.app / .dmg)
pnpm tauri icon app-icon.svg   # regenerate icons
```

## Skills

Project skills live in `.claude/skills/`. Load the matching one before touching that area:

- `tauri-fundamentals`: `tauri.conf.json`, capabilities, build, Cargo profile.
- `tauri-commands`: adding or changing `#[tauri::command]`s, `AppError`, managed state, TS wrappers.
- `tauri-frontend`: `invoke`, channels/events from React, Vite config, titlebar and windows.
- `tauri-patterns`: dialogs, files, background tasks, channels, tray/menu.
- `tauri-plugins`: adding a `tauri-plugin-*`, permissions and scopes.

## Layout

```text
src/
  lib/types.ts        Mirrors src-tauri/src/models.rs (keep in lockstep)
  lib/ipc.ts          call(): invoke that always rejects with AppError { kind, message }
  lib/commands.ts     The only file that knows command names
  store/              workspace (projects, threads, messages), git, ui (layout, terminals), toasts
  components/sidebar  Projects + threads, Done filter, search
  components/chat     ChatView, Composer, Overview ("On <project>" column)
  components/panel    RightPanel tabs: ChangesView/DiffFile/BranchMenu, FilesView, TerminalView
  components/settings ⌘, dialog: Account (profile, GitHub) and AI (Claude Code status)
  components/ui       Menu (portal popover), IconButton
src-tauri/src/
  lib.rs              Builder, plugins, managed state, the single generate_handler! list
  error.rs            AppError, serialized as { kind, message }
  models.rs           Serde types (camelCase) shared with the frontend
  state.rs            WorkspaceState (Mutex<WorkspaceStore>)
  commands/           Thin #[tauri::command]s: workspace, profile, github, ai, git, files, terminal
  services/           Plain Rust, no Tauri types: workspace store, git, files, terminal, agent
```

## Rules

- Rust owns system access. The webview never sends absolute paths: projects are picked with the native dialog in Rust (`open_project`), and every later command takes a `projectId` plus a relative path checked by `services::files::resolve_existing` / `validate_relative`.
- A worktree id works wherever a `projectId` does (`WorkspaceStore::project_root` resolves both), so git, files, search and terminals run on either. The frontend calls that folder the active root (`useActiveRoot`).
- Threads are bound to a branch (`Thread.branch`) and optionally a worktree. Sidebar tree: project > worktree > branch > thread. A new thread branches off the up-to-date default branch (`git::start_thread_branch`); the chat blocks sending while the checkout is on another branch (`BranchBanner`).
- Sidebar, chat, branch menu and Changes follow one selection (`activeThreadId` / `activeBranch` in the workspace store). Opening a thread or clicking a branch row moves that folder's checkout to the branch (`alignCheckout`, one `git switch` at a time per folder, never at launch); picking a branch in `BranchMenu` calls `selectBranch`, which opens the branch's latest thread or, when it has none, starts a thread on it (`activeBranch` only holds the picked branch until that thread exists). The banner stays as the fallback when git refuses the switch.
- Changes diffs the checkout against where HEAD left `origin/<default>` (else the local default): the branch's commits plus staged, unstaged and untracked work (`git::diff_base`).
- Without a git repo, branches, worktrees and Changes are disabled with a tooltip; threads stay flat.
- Branch actions (commit, pull, push, rebase, rename, delete) live in `components/git/GitActionDialog.tsx` and are offered by the sidebar branch rows and the overview's "Quick actions". Each one asks in a dialog first. Commit, pull, push and rebase act on HEAD and fail if the named branch is not checked out. Pull is fast-forward only, a conflicted rebase is aborted, and delete needs `-D` only after a second confirm (`needsForce`). Rename and delete follow the branch's threads project-wide.
- Commands stay thin: resolve the project root, call a service, return `AppResult<T>`. Blocking work (git, fs) goes through `spawn_blocking`.
- Errors are `AppError` with a `kind` the UI can branch on (`notFound`, `invalidInput`, `notGitRepo`, `git`, `internal`). Never `unwrap()` in a command.
- Git runs through the `git` CLI with fixed args and `--relative`, so a project inside a larger repo only sees its own files. Branch names are validated with `git check-ref-format`.
- Terminal output streams over a `Channel` as raw bytes; input, resize and close are separate commands. Sessions are killed on app exit. Each folder (project or worktree) has its own shells; showing the Terminal tab reuses them and only opens one when there is none (`ensureTerminal`), the `+` button adds another.
- New command: write the service function, the thin command, register it once in `lib.rs`, mirror types in `types.ts`, add the wrapper in `commands.ts`.
- New plugin: crate, `.plugin(...)`, capability permission in `src-tauri/capabilities/default.json`, JS package only if the webview calls it.
- No polling from the webview. Git state refreshes on project/tab change, window focus, after git actions, and shortly after Enter in a terminal.
- Swappable implementations use the Strategy pattern: a trait, one struct per provider, injected at startup. The chat agent is `services::agent::AgentProvider`; `ClaudeCodeAgent` (over the injected `ClaudeCli`) is injected in `lib.rs`, `OfflineAgent` is the no-op fallback.

## Look and feel

Dark, quiet, dense, close to the Raycast/Codex desktop style: inset rounded sidebar, overlay titlebar with native traffic lights (`titleBarStyle: Overlay`), pill-shaped tab groups (`.pill-group`), muted secondary text, green/red diff stats. Reuse the CSS tokens (`--bg-*`, `--text-*`, `--border*`, `--add-*`, `--del-*`) instead of new hex values. Drag regions need `data-tauri-drag-region` on each element, not just the parent.

- Toolbars sit on the traffic lights' centre line (y = 26): `trafficLightPosition` in `tauri.conf.json` (tao puts the button centre at `y − 2`, so y = 28), the 38px sidebar header inside its 7px inset, and `padding-top: 6px` on the 46px chat/panel topbars. Change one, change all. With the sidebar hidden, the chat topbar shows two round bordered buttons (`.icon-btn-round`) next to the lights.
- Motion: every panel, sidebar and tree slides with `width` transitions using `--t-move`/`--ease`; they stay mounted and are clipped (`overflow: hidden`, `inert` when closed) instead of unmounted. Hover states on buttons use `--t-fast`.
- Lists with hover (`sidebar rows, tree, overview, menus, recents, terminal tabs`) wrap in `HoverList` and give rows the `hover-item` class: one `.hover-pill` per list is CSS-anchor-positioned to the hovered row and glides between rows. The panel tabs use the same trick for the active pill (`.tab-indicator`). Set `--hover-radius`/`--hover-bg` per list; `@supports not (anchor-name)` falls back to plain `:hover`.
- Icon-only buttons go through `IconButton` (`label` is required and becomes the tooltip, optional `shortcut`). Non-`IconButton` icon controls use `useTooltip`. Copy is terse: short verbs, no sentences where a word works.
- The right side has no borders: containers are inset cards (`--bg-sidebar`) separated by spacing. The only line is the grip on the panel's left edge, which grows to full height on hover.
- ⌘P opens `components/search/SearchDialog.tsx` (files, text, threads; this project or all). Backend: `services::search` (`ignore` crate walk, so `.gitignore` is respected) via `search_files` / `search_text`. Opening a text hit calls `selectFile(project, path, line)` and the editor jumps to the line.
- The side panel starts closed on every launch (not persisted). Only Changes, Files and Terminal open it; the branch row in the overview opens the branch menu instead.

## AI and accounts

- Each turn runs `claude -p --output-format stream-json --verbose --include-partial-messages --model <alias> --permission-mode plan` in the thread's folder (project or worktree), prompt on stdin, `--resume <session_id>` per thread. Read-only: no edits yet. Failures come back as an assistant message, not an error.
- `send_message` saves the user's message first, then streams `TurnEvent`s (`delta`, `reset`) over a `Channel` while the agent writes; the saved messages come back when the turn ends. The store keeps the live text in `drafts[threadId]` and shows the user's message at once. A turn that fails after streaming saves the partial text plus an "Interrupted" activity line.
- Assistant text renders as markdown (`components/chat/Markdown.tsx`: react-markdown + remark-gfm, no raw HTML). Fenced code goes through `lib/highlight.ts` (`highlightTagToHtml`), links are plain underlined text (a click must not navigate the webview), images show their alt text. Developing this app inside itself: switching branches rewrites `src-tauri/`, which restarts `tauri dev`; use `pnpm tauri dev --no-watch` or keep threads in a worktree.
- `claude` is found in known install paths, then via a login shell (apps opened from Finder lack the shell PATH). Status comes from `claude auth status`. Models are a static alias list in `services::claude`.
- The model is per thread (`Thread.model`); new threads start with `ui.lastModel`. Recents live in `tiny-coder:ui`.
- GitHub sign-in is the OAuth Device Flow (`services::github`). The client ID comes from `TINY_CODER_GITHUB_CLIENT_ID` (runtime or build time); without it the button is disabled. The token lives in the macOS Keychain, never in `profile.json` or the webview.

## Persistence

- Profile (name, email, GitHub login): `profile.json` next to `workspace.json`.
- Projects, worktrees, threads and messages: `workspace.json` in the app data dir (`~/Library/Application Support/dev.oscarperez.tinycoder/`).
- Worktree folders: `~/.tiny-coder/worktrees/<projectId>/<branch>`, created on first use. Removing one asks twice: plain `git worktree remove`, then `--force` only after the user confirms.
- Layout preferences: `localStorage` (`tiny-coder:ui`), last selection: `tiny-coder:selection`.

## Next

- Stream tool calls, edits and permissions too (activity lines); reply text already streams.
- Syntax highlighting in the diff view (the file viewer has it).
- File watcher in Rust to push git changes instead of refreshing on focus.
