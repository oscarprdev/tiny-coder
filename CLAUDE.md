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
  store/              workspace (projects, threads, messages), live (the running turns), git, ui (layout, terminals), toasts
  components/sidebar  Projects + threads, search
  components/chat     ChatView, Composer, Overview ("On <project>" column)
  components/panel    RightPanel tabs: ChangesView/DiffFile/BranchMenu, FilesView, TerminalView
  components/settings ⌘, dialog: Account, Appearance, Shortcuts, then Integrations: GitHub (Git connector), Claude Code and Grok (AI providers)
  components/ui       Menu (portal popover), IconButton
src-tauri/src/
  lib.rs              Builder, plugins, managed state, the single generate_handler! list
  error.rs            AppError, serialized as { kind, message }
  models.rs           Serde types (camelCase) shared with the frontend
  state.rs            WorkspaceState (Mutex<WorkspaceStore>)
  commands/           Thin #[tauri::command]s: workspace, profile, github, ai, git, files, terminal
  services/           Plain Rust, no Tauri types: workspace store, git, files, terminal, agent, claude (+ claude_stream: the stream-json parser, claude_tasks: the agent's checklist), grok
```

## Rules

- Rust owns system access. The webview never sends absolute paths: projects are picked with the native dialog in Rust (`open_project`), and every later command takes a `projectId` plus a relative path checked by `services::files::resolve_existing` / `validate_relative`.
- A worktree id works wherever a `projectId` does (`WorkspaceStore::project_root` resolves both), so git, files, search and terminals run on either. The frontend calls that folder the active root (`useActiveRoot`).
- A folder (project or worktree) has one checked-out branch and every thread in it works on that branch; threads store no branch. The sidebar is project > its own threads, then its worktrees (each with its threads); the project and worktree rows show the folder's branch as a small grey tag (`useFolderBranch`), thread rows show none. A new thread does not create a branch.
- Creating a worktree (the project menu's Create button, which shows a spinner meanwhile) also creates its first thread and opens it. Opening the name field already fetches the default branch (`prepare_worktree`), and a fetch the app did in the last 5 minutes is reused, so Create does not wait for the network.
- Sidebar, chat, branch menu and Changes follow the active folder (`useActiveRoot`). Picking a branch in `BranchMenu` is a plain `git switch` of the whole folder, so it changes the branch of all its threads; it never swaps the open thread. Opening a thread never moves a checkout.
- Changes diffs the checkout against where HEAD left `origin/<default>` (else the local default): the branch's commits plus staged, unstaged and untracked work (`git::diff_base`).
- The Changes tab has a Branch / Uncommitted toggle (`ui.changesScope`, `git.working`). Opening it from elsewhere starts on Branch; clicking a file in the chat's changes card (`openDiff`) opens it on Uncommitted with that file's diff expanded, so the card shows the file's own change, not the whole branch.
- Without a git repo, branches, worktrees and Changes are disabled with a tooltip; threads stay flat.
- The overview lists the pull requests opened from the folder's branch under Quick actions (`components/chat/PullRequests.tsx`, `git_pull_requests`, the `PullRequestProvider` strategy, GitHub remotes only, read from the `origin` URL). It loads when the branch changes or after a push, and on window focus at most once a minute; a click opens the PR in the browser.
- Branch actions (commit, pull, push, rebase, rename) live in `components/git/GitActionDialog.tsx` and are offered by the overview's "Quick actions". Each one asks in a dialog first, except the chat's Commit and Push buttons (`components/chat/TurnActions.tsx`), which act at once: Commit uses the first line of the thread's last prompt as its message. Commit, pull, push and rebase act on HEAD and fail if the named branch is not checked out. Pull is fast-forward only, a conflicted rebase is aborted.
- Commands stay thin: resolve the project root, call a service, return `AppResult<T>`. Blocking work (git, fs) goes through `spawn_blocking`.
- Errors are `AppError` with a `kind` the UI can branch on (`notFound`, `invalidInput`, `notGitRepo`, `git`, `internal`). Never `unwrap()` in a command.
- Git runs through the `git` CLI with fixed args and `--relative`, so a project inside a larger repo only sees its own files. Branch names are validated with `git check-ref-format`.
- Terminal output streams over a `Channel` as raw bytes; input, resize and close are separate commands. Sessions are killed on app exit. Each folder (project or worktree) has its own shells; showing the Terminal tab reuses them and only opens one when there is none (`ensureTerminal`), the `+` button adds another.
- New command: write the service function, the thin command, register it once in `lib.rs`, mirror types in `types.ts`, add the wrapper in `commands.ts`.
- New plugin: crate, `.plugin(...)`, capability permission in `src-tauri/capabilities/default.json`, JS package only if the webview calls it.
- Git is read with one command: `git_snapshot` (overview, branch diff, uncommitted diff, untracked files; its `git` calls run in parallel). Sidebar rows only need the branch, so they use `git_overview` (`refreshOverview`), which reads no files. The store keeps the objects of files that did not change (`reuseFiles`), and `DiffFile` is memoized on them: do not copy `FileDiff`s on the way.
- No polling from the webview. Git state refreshes on project/tab change, window focus, after git actions, when a chat turn ends, and shortly after Enter in a terminal.
- Swappable implementations use the Strategy pattern: a trait, one struct per provider, injected at startup. The chat agent is `services::agent::AgentProvider`; `ClaudeCodeAgent` (over the injected `ClaudeCli`) and `GrokAgent` (over `GrokCli`) are injected in `lib.rs` into `Agent`, which picks one per turn from the thread's model (`Provider::of_model`: ids starting `grok:` are Grok), `OfflineAgent` is the no-op fallback. A session id belongs to the agent that made it: switching provider starts a fresh session.

## Look and feel

Dark, quiet, dense, close to the Raycast/Codex desktop style: inset rounded sidebar, overlay titlebar with native traffic lights (`titleBarStyle: Overlay`), pill-shaped tab groups (`.pill-group`), muted secondary text, green/red diff stats. Reuse the CSS tokens (`--bg-*`, `--text-*`, `--border*`, `--add-*`, `--del-*`) instead of new hex values. Drag regions need `data-tauri-drag-region` on each element, not just the parent.

- Every list of items (menus, pickers, skills, sidebar rows, results, recents) leaves `--list-gap` (2px) between them: add the list to the shared rule above `.hover-list` in `app.css`, or give a section inside one the `list-section` class. Only the file explorer's rows touch.
- Toolbars sit on the traffic lights' centre line (y = 26): `trafficLightPosition` in `tauri.conf.json` (tao puts the button centre at `y − 2`, so y = 28), the 38px sidebar header inside its 7px inset, and `padding-top: 6px` on the 46px chat/panel topbars. Change one, change all. With the sidebar hidden, the chat topbar shows two round bordered buttons (`.icon-btn-round`) next to the lights.
- Motion: every panel, sidebar and tree slides with `width` transitions using `--t-move`/`--ease`; they stay mounted and are clipped (`overflow: hidden`, `inert` when closed) instead of unmounted. What is costly mounts on first use: `Collapse` content, the Changes diffs, Files and Terminal (their code preloads after startup). Hover states on buttons use `--t-fast`.
- The left sidebar's width is the user's: drag its right edge (`components/sidebar/SidebarResize.tsx`, `col-resize` cursor, double-click for the default; `ui.sidebarWidth`, 220 to 480, persisted) and `App` writes it to `--sidebar-w` on `<html>`, which the slot, the panel's width and the window's minimum width (`useWindowMinWidth`) all read. Row names take the whole row up to the 22px hover slot and only ellipsize on overflow, the branch tag first.
- The panel's width is one expression (`min(--panel-w, max(380px, 100vw - sidebar - chat min))`), not a `max-width`, so Shrink after Expand animates the whole way. The Branch / Uncommitted toggle has a sliding pill (`.scope-indicator`, same anchor trick as the panel tabs).
- Sidebar tree: a project's or worktree's children live in `TreeCollapse` (grid `0fr`→`1fr`, stay mounted and `inert` when closed) and each row fades in after the one above it (`--i`, `indexStyle`). The only tree line ties the project's folder to its worktrees (`.tree-item.is-worktree`): it runs down past the project's own threads, which come first, and there is none without worktrees or inside a worktree. Rows reorder by dragging (`lib/useReorder.ts`, pointer events, not HTML5 DnD, which Tauri's drop handling interferes with): threads among the threads of their folder, worktrees among the project's worktrees (never between threads), projects among projects, each moving as a block with its children: the block itself lifts and follows the pointer (`.is-dragging`, `translateY` set straight on the elements) while the others slide aside, and the new order is committed on release (Esc cancels). The order is stored in `tiny-coder:order` (`store/order.ts`, `sortBy`; new threads first, new projects and worktrees last) and is off while searching.
- Lists with hover (`sidebar rows, tree, overview, menus, recents, terminal tabs`) wrap in `HoverList` and give rows the `hover-item` class: one `.hover-pill` per list is CSS-anchor-positioned to the hovered row and glides between rows. The panel tabs use the same trick for the active pill (`.tab-indicator`). Set `--hover-radius`/`--hover-bg` per list; `@supports not (anchor-name)` falls back to plain `:hover`.
- Icon-only buttons go through `IconButton` (`label` is required and becomes the tooltip, optional `shortcut`). Non-`IconButton` icon controls use `useTooltip`. Copy is terse: short verbs, no sentences where a word works.
- The right side has no borders: containers are inset cards (`--bg-sidebar`) separated by spacing. The only line is the grip on the panel's left edge, which grows to full height on hover.
- A thread row's right side shows its state where the hover actions appear: a spinner while a turn runs, a green tick (`--done`) once it ended (`workspace.finished`, cleared when the thread is opened or sent to). A thread that is not open and has unsent text in its composer (`store/composerDrafts.ts`, one text per thread, in memory) shows `Draft: <title>` (only "Draft:" in `--draft`), never the text. Every row has one 22px slot at its right edge, always in the same place: the spinner or tick, replaced by the 3 dots on hover; New thread and New worktree live in that menu.
- ⌘P opens `components/search/SearchDialog.tsx` (files, text, threads; this project or all). Backend: `services::search` (`ignore` crate walk, so `.gitignore` is respected) via `search_files` / `search_text`. Opening a text hit calls `selectFile(project, path, line)` and the editor jumps to the line.
- The side panel starts closed on every launch (not persisted). Only Changes, Files and Terminal open it; the branch row in the overview opens the branch menu instead.

## AI and accounts

- Each turn runs `claude -p --output-format stream-json --verbose --include-partial-messages --model <alias> --permission-mode <mode>` in the thread's folder (project or worktree), prompt on stdin, `--resume <session_id>` per thread. Failures come back as an assistant message, not an error.
- The permission level is per thread like model and effort (`Thread.permission`, `ui.lastPermission`, `lib/permission.ts`, `components/chat/PermissionPicker.tsx` next to the effort picker, `set_thread_permission`, `send_message` takes `permission`). `services::claude::Permission` (serde camelCase, default `edit`) maps it to flags: `readOnly` = `--permission-mode plan`; `edit` = `acceptEdits`, shell denied (the default; threads saved without the field run as `edit` and the picker shows `ui.lastPermission` until they are sent to); `editShell` = `acceptEdits` plus `--allowedTools` `Bash(rg:*)`, `fd`, `bat`, `eza`, `git status`, `git diff`, `git log`; `full` = `bypassPermissions`. Picking Full access the first time asks in a dialog (`ui.fullAccessAck`); it bypasses the rule that commit and push are the user's, from the chat buttons. Grok ignores the level (it has its own `--allow`/`--deny`), so its picker is disabled with a tooltip.
- `send_message` saves the user's message first, then streams `TurnEvent`s (`delta`, `reset`) over a `Channel` while the agent writes; the saved messages come back when the turn ends. `store/live.ts` keeps the running turn (`messages`, `draft`, `notice`) apart from the workspace store and applies events in batches (40 ms), so only `LiveTurn` renders while the agent writes; the user's message shows at once. A turn that fails after streaming saves the partial text plus an "Interrupted. <why>" activity line. A turn has no total time limit, only a silence limit (`TURN_SILENCE`), and its session id is kept when it is stopped or fails.
- What the agent does is saved and shown, not only its answer. `services::claude_stream::StreamParser` reads the CLI's stream-json into `TurnEvent`s: `delta`/`reset` (live text), `text` (a finished text block), `step` (a `ToolStep`: read, edit, write, run, search, web, agent, thought, other) and `stepResult` (output clipped to 4000 chars, `isError`). Sub-agents run in the background: the result of their call only says they were launched, so their step stays open until `task_notification`, with `stepProgress` (tools, tokens) meanwhile; their own steps carry `parentId` and are clipped shorter. `tasks` is the agent's checklist (`claude_tasks`, from `TaskCreate`/`TaskUpdate`/`TodoWrite`), saved as one step with `tasks` per turn; the turn's environment turns those tools on (`CLAUDE_CODE_ENABLE_TODO_TOOLS`) and forwards sub-agent text (`CLAUDE_CODE_FORWARD_SUBAGENT_TEXT`), which is their report. `notice` (retrying, summarizing context) is live only. New data on a step goes in a new optional field, never a new enum value: an older build must still read `workspace.json`. `agent::TurnLog` turns them into the turn's messages in order: `assistant` texts and `step` messages (`Message.step`), the last one with `Message.durationMs` (how long the turn ran); Grok only streams text. The saved messages replace the live ones when the turn ends. `lib/turns.ts` (`buildWork`, `groupTurns`) folds a run of agent messages into a turn, with a sub-agent's steps under its own. `components/chat/LiveTurn.tsx` renders the running one and `Steps.tsx` the finished ones: live, the work shows open, with each run of steps in a collapsible group titled "Read 4 files and ran a command" that folds once the agent moves on (rows: Read, Edit/Write with a diff, Run Command with a card and output, Search, Thought for 7s, Agent with its current step, counts and report; a step over 2s says how long it took), then the checklist (`TaskList`) and a status line with the time so far; once over, the work folds under "Worked for 57s" and the answer shows, then the Changes card and Commit/Push (`TurnActions`, last turn only), then a footer with Copy and the time the turn ended.
- The chat stays at its end while the user is there (`ChatView`): a `ResizeObserver` on the messages and on the scroll area follows streaming, folds opening and closing and the composer growing. Scrolling up lets go; coming back to the end, or sending a message, takes hold again.
- Assistant text renders as markdown (`components/chat/Markdown.tsx`: react-markdown + remark-gfm, no raw HTML). Fenced code goes through `lib/highlight.ts` (`highlightTagToHtml`), links never navigate the webview, they are handled in `components/chat/Link.tsx` (colored `--link`, `--link-hover-bg` on hover): a click on a web link opens it in the browser (`open_link`, http(s) only), a github.com pull request, issue, commit or repo renders as a chip whose hover card comes from `link_info` (`services::link_info`, the `LinkInfoProvider` strategy, signed in with the Keychain token when there is one; details load on first hover), any other web link shows a host and path card, and a link to a file of the active folder (relative, absolute inside it or `file://`, optional `:line`) shows its file type icon and opens in the Files tab. Images show their alt text. Developing this app inside itself: switching branches rewrites `src-tauri/`, which restarts `tauri dev`; use `pnpm tauri dev --no-watch` or keep threads in a worktree.
- `claude` is found in known install paths, then via a login shell (apps opened from Finder lack the shell PATH). Status comes from `claude auth status`. Models are a static alias list in `services::claude`.
- The model is per thread (`Thread.model`); new threads start with `ui.lastModel`. Recents live in `tiny-coder:ui`. Effort works the same way (`Thread.effort`, `ui.lastEffort`, default `high`, passed as `--effort`; levels in `lib/effort.ts` and `services::claude`). Sending with a different model than the thread's last turn (`Thread.turnModel`, `ThreadSummary.turnModel`; `model` also follows the picker) saves a `model` message before the user's (text: the model's name) and the chat shows it at once as a "Switched to <name>" divider. The Claude brand mark is `components/ui/ClaudeIcon.tsx` (picker, divider, Settings > AI), never a generic icon.
- Every dropdown in the chat (add context, model, effort) uses `className="chat-menu"` on `Menu`, so they share one background, font size, text colour and hover; the current choice is `is-checked`, not a check icon. Tooltips all come from `useTooltip`/`IconButton`.
- Spinners are `components/ui/Spinner.tsx` (the Geist look: 12 bars fading in turn, current text colour); `@vercel/geistcn` does not exist on npm and the app takes no component library. Toasts fade and slide in, and out through `dismiss` (`closing`, then removed after `EXIT_MS`).
- While a turn runs the send button is a Stop button (`stop_turn` -> `services::turns::TurnRegistry`, one stop flag per thread, checked by `run_streaming`, which asks the `claude` process to end so it can stop its own commands, and kills it after 2s). The reply written so far is saved plus a "Stopped" activity line. Sending a message while the agent answers stops that turn first and waits for its messages to be saved (`inflight` in the workspace store), so the order in the thread stays right. Deleting a thread, worktree or project stops its turns the same way first (`settleTurns`), and quitting stops them all and waits up to 3s for their work to be saved (`TurnRegistry::stop_all`).
- The composer's `+` ("Add context", tooltip spans the composer through `IconButton tooltipOver`) opens a menu with "Upload files". Rust shows the file dialog (`pick_attachments`) and copies the picks (max 10, 25 MB each) into `attachments/` in the app data dir, returning ids. `send_message` takes the ids, lists the copies in the prompt and passes that folder with `--add-dir`, since Claude Code cannot read outside the thread's folder.
- Selecting code in a diff (`DiffFile`, rows carry `data-hunk`/`data-line`) or in the file viewer (`CodeEditor`) shows the "Add to thread" / "New thread" tooltip on mouse-up (`components/chat/SelectionTooltip.tsx`, line math in `lib/selection.ts`). Either one adds a `CodeSelection` to `store/references.ts` for that thread (`lib/references.ts`: a new thread is created in the active folder when asked for or none is open); nothing is sent. The composer shows them as blue `ReferenceChip`s (`--link` on `--link-hover-bg`, removable, max 10). `send_message` takes `references` (path, lines, `removed`, code): Rust validates them (`services::references`), the agent prompt gets path, lines and a fenced code block, and the saved `Message.references` keeps only path and lines, which the history renders as the same chips. Diff lines use new-file numbers; a selection of only removed lines uses old-file numbers with `removed`.
- The composer has two layouts only: one row (`+`, text, model, effort, send) or stacked (`.is-stacked`: chips and text on top, the controls below), never a wrapped in-between. It stacks when the text outgrows one line (and stays stacked until the text is empty, so it does not flip while typing) or when the composer is too narrow to leave the text as much room as the controls row takes (`+`, model, effort, send measured together; `composerWidths().oneRow`, re-checked by a `ResizeObserver` when the sidebars, the panel or the model name resize it). The controls are `.composer-bar`, which is `display: contents` in the single row. The same measurement sets the window's minimum width (`lib/windowMinWidth.ts`, `ui.composerMinWidth`, `setMinSize`): the open sidebar (`--sidebar-w` + `--sidebar-inset`), the open overview column (`--overview-w`, it shares the chat's width) and the stacked composer (`composerWidths().stacked`: the controls row below the text, the narrowest it gets) with the chat column's side padding, so shrinking the window moves the text to the top row first and only then hits the minimum; `minWidth` in `tauri.conf.json` only applies until a composer is measured. The chat is laid out at least `--chat-min-w` (the composer width, set on `.app` as `--composer-min-w`, plus the overview while open) and the side panel's `max-width` leaves it that, down to the panel's own 380px; the pickers never shrink or truncate (the measured width is their natural one, so the minimum can't ratchet down), the layout makes room for them.
- GitHub sign-in is the OAuth Device Flow (`services::github`). The client ID comes from `TINY_CODER_GITHUB_CLIENT_ID` (runtime or build time); without it the button is disabled. The token lives in the macOS Keychain, never in `profile.json` or the webview.

## Settings, theme and shortcuts

- The settings nav is fixed and only the page scrolls; the dialog is at least 75% of the window high and 50% wide. Order: Account, Appearance, Shortcuts, then Integrations > Git connector (GitHub) and AI providers (Claude Code, Grok).
- Theme: Dark or Light (`store/theme.ts`, `localStorage` `tiny-coder:theme`), applied as `<html data-theme>` by an inline script in `index.html` before first paint. All colors are tokens in `app.css` (`:root[data-theme="light"]` overrides them); never add a hex or `rgba` literal in a component rule. xterm and highlight.js colors follow the theme too (`TerminalView`, `--hl-*`).
- Shortcuts: `lib/shortcuts.ts` lists the 7 commands and their defaults, `store/shortcuts.ts` keeps only the user's overrides (`tiny-coder:shortcuts`), `App.tsx` runs them. A combo needs ⌘, ⌃ or ⌥, cannot repeat and cannot be a reserved one (⌘Q, ⌘W, ⌘C, ⌘V, ⌘X, ⌘A, ⌘Z, ⌘S, ⌘M, ⌘H). Tooltips read `useShortcutLabel(id)`, never a hardcoded combo.
- Grok (`services::grok`): turns run `grok -p <prompt> --output-format streaming-json --allow 'Edit(**)' --deny 'Bash(*)'` (edits yes, shell no), no effort, model `grok:default` runs without `--model`. `grok` has no status command: connected means its sign-in file (`~/.grok/auth.json`) or `XAI_API_KEY` exists, the file is never read. "Connect Grok" runs `grok login` from Rust, which opens the browser; Rust waits for the process (no polling), so a cancel or denial in the browser comes back as `denied`. The page also looks again when the window regains focus.

## Persistence

- Profile (name, email, GitHub login): `profile.json` next to `workspace.json`.
- Projects, worktrees, threads and messages: `workspace.json` in the app data dir (`~/Library/Application Support/dev.oscarperez.tinycoder/`).
- Worktree folders: `~/.tiny-coder/worktrees/<projectId>/<branch>`, created on first use. Removing one asks twice: plain `git worktree remove`, then `--force` only after the user confirms. The folder is moved aside (`.removed-<id>`) and deleted in the background; leftovers are swept at launch.
- Layout preferences: `localStorage` (`tiny-coder:ui`), last selection: `tiny-coder:selection`.

## Next

- Stream permission requests too; steps (reads, edits, commands, thoughts) and reply text already stream.
- Syntax highlighting in the diff view (the file viewer has it).
- File watcher in Rust to push git changes instead of refreshing on focus.
