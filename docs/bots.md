# Bots

A bot is a saved agent the user talks to, that can act on the app: create and link automations, work in threads on other branches, open and merge pull requests. What it may do is chosen by the user, for each bot and each project.

The user talks to the orchestrator, which makes bots and gives them work, or to any bot directly.

## Parts

```text
user ── chat (an ordinary thread) ──► turn of the provider's CLI
                                        │  MCP over loopback, one token per turn
                                        ▼
                              services/bot_server.rs   who calls, which tools
                                        ▼
                              services/bot_policy.rs   may this bot do this, in this project?
                                        ▼
                              bot_tools.rs             does it

automations ─┐
threads      ┤
pull requests┼─► project_watch.rs publish() ─► services/activity.rs ─┬─► the bot's next turn
conflicts   ─┘                                                       ├─► its list_activity tool
                                                                     └─► the webview
```

## Model

```text
Bot        id, name, instructions, model, effort, projects[], servers[], requests[], threadId, seen
BotProject projectId, permission, can[]
BotRequest id, access, why, askedAt
access     { kind: project, projectId } | { kind: ability, projectId, ability }
           | { kind: permission, projectId, permission } | { kind: server, serverId }
```

- `projects` is the whole policy: a project that is not in it does not exist for the bot. The first one is its home, where a new chat is made.
- `permission` is the level (Read only, Edit, Edit + shell, Full access) of what the bot starts in that project: threads and automations. The level of the chat itself is its composer's, as in any thread; it starts as the home's.
- `can` lists what the bot is allowed there. What is not listed is refused, and a name a build does not know is dropped when read, so it is never allowed by mistake.
- `servers` are the MCP servers of Settings (Linear, say) its own turns always have, without an `@`. The threads it starts don't: the bot tells them what they need.
- `requests` is what was asked for it and the user has not answered.
- Removing an MCP server in Settings takes it from every bot's `servers` and requests first, as a new server may get its id. Disconnecting a built-in one is the same, so connecting it again gives it to no bot.
- A bot left without projects is kept, and cannot be opened until it is given one.

## The orchestrator

A bot of the app's own, with the id `orchestrator`, saved with the others the first time the Bots view opens. The user changes its instructions, model and servers, and can't delete it.

- It sees every project and every thread a bot started, and has no ability in any project: `projects` is empty in the file, and its tools see all of them with an empty `can`. It gets things done by giving them to bots, so what may be done is still each bot's policy.
- Its chat is a thread with no project (`projectId` is empty) that runs in a folder of the app's, `bots/orchestrator/` in the data dir, so it reads no repo's instructions and edits none. It is emptied before its agent starts (not while another turn or run of it works there), so instructions a turn wrote there never reach the next one; if it can't be emptied the turn is refused. Its `/` list asks for skills with an empty `projectId`: the home folder's and the built-in ones.
- Its own tools, which no other bot has:

| Tool | Notes |
| --- | --- |
| `list_bots` | Their instructions, projects, servers, pending requests and whether they work |
| `create_bot` | Name, instructions and projects, each with what the form starts with: Edit, and worktrees, threads and automations. With the model and effort of the turn |
| `ask_bot` | Sends a message to a bot's chat, made if it has none, with the model, effort and level that chat has. Returns at once; the answer comes back as a report. Not while the bot works; at most 5 bot chats at work at once on a message of the orchestrator's |
| `read_bot` | The last messages of its chat, whether it works, and its threads |

- A message a bot wrote is marked with who did (`Message.botId`), in a bot's chat or in a thread it started. It never counts as the user's: an `@server` in it gives nothing, then or later, and a `/name` in it asks for no skill. A parallel run is told of it as the bot's, not the user's.
- A bot is told when a message comes from the orchestrator. Bots can't ask the orchestrator nor each other, and a report turn can only read, so there are no loops.

## Reports

A turn a bot asked for tells who asked how it ended: the app sends that as a message to their chat, which gets a turn to tell the user.

| What ended | Who is told | The message |
| --- | --- | --- |
| A thread a bot started (`start_thread`, `send_to_thread`, `fix_conflicts`) | That bot | `Thread "<title>" finished.` and its last answer, or `Thread "<title>" failed: <why>` |
| A bot's chat turn the orchestrator asked for (`ask_bot`) | The orchestrator | The bot's answer, or `Failed: <why>` |

- What an `ask_bot` turn starts, and the report turns that follow, are still the orchestrator's: user, orchestrator, bot, thread ends, bot told, orchestrator told. When the user talked to the bot, only the bot is told. The orchestrator tells nobody. That it is the orchestrator's is kept only in memory.
- Not told: a turn that was stopped, a quit, a bot, thread or chat that is gone by then, and turns the user sent.
- A report's `Message.botId` is the bot whose work it is. In the chat of bot X, a message with a `botId` is a report when X is the orchestrator or the `botId` isn't the orchestrator's (`services::bots::is_report`). The bot's own chat shows it as "From a thread it started".
- **A report turn only tells.** It runs as Read only, so it has the reading tools and `request_access`, and no MCP server: there can be no loop, and text from outside can't start work. The thread keeps its own permission, model and effort.
- It waits until the chat is free, and a moment more, so a message the user queued goes first. Each ended turn is one report.

## Requests

More than what a bot has is asked for and never taken: `request_access`, which every bot has for itself and the orchestrator for any bot, saves a `BotRequest` with the reason in the bot's words. The user answers it in the bot's settings (`answer_bot_request`): Allow changes the policy, as the form would, and Deny drops it.

- A bot can ask only about projects it has. The orchestrator can ask for any project for a bot; an ability or a level only in a project that bot has, so it asks for the project first.
- A level is only asked higher than the bot's. Only a server connected in Settings can be asked for, and every bot is told which are.
- What it already has is not asked again, nor what is already waiting. At most 20 wait per bot.
- Allowing changes the policy (and the chat's level, as the form does) and nothing else: nothing starts by itself. `schedule` comes with `automations`.
- A request goes when the bot gets what it asked by any other way, or loses the project it was about.

## Abilities

| Ability | Tools | Notes |
| --- | --- | --- |
| always | `request_access`, `list_projects`, `list_worktrees`, `list_threads`, `read_thread`, `list_automations`, `list_pull_requests`, `list_activity` | Only what is in the bot's projects, and only the threads it started |
| `worktrees` | `create_worktree` | |
| `threads` | `start_thread`, `send_to_thread` | With the project's `permission`; at most 5 at work at once a bot |
| `automations` | `create_automation`, `link_automations` | As drafts |
| `schedule` | `create_automation` with `ready`; linking to, or linking and unlinking, a Ready one | On top of `automations` |
| `openPullRequests` | `open_pull_request` | Pushes the branch first |
| `mergePullRequests` | `merge_pull_request` | Only one the forge says is ready, and only at the commit the bot names, which is the one it read |
| `fixConflicts` | `fix_conflicts` | Starts a thread with Full access, as git needs it, on a text of the app's own: the bot adds no words to it, and the branch is not named. Not while another agent works in the folder |

Rules that hold for every tool:

- The check is in one place, before the tool runs, and reads the saved bot again on each call, so a change in the form counts at once, also in the middle of a turn.
- A tool names the project it acts on. No tool takes a permission: it is the policy's.
- Something outside the bot's projects answers as if it did not exist.
- A turn whose level is Read only has the reading tools only, whatever the policy says.
- An automation linked by a bot may not have more permission than the bot has in that project.
- `request_access` is offered in a Read only turn too, as it changes nothing the bot can do. Claude and Codex may still refuse it there, as it is not marked read-only.
- What a bot writes never gives an agent the user's MCP servers: an `@server` in a message it sends counts for nothing, and one in an automation's prompt is refused. A prompt that asks for a skill as `/name` is refused the same way, as a run would expand it.
- A new ability is a member of `Ability`, the rows of its tools and its row in the form's table (`lib/bots.ts`); nothing else decides.

What the policy cannot do: an agent with Full access has a terminal, so it can run `git` or `gh` by itself, merging included. Abilities are a real limit below Full access; with it they only say which of the app's tools there are. The form says so. Such an agent can also read the token of a bot's turn while that turn runs, as any file of the user's.

## Activity

One log of what happens in the projects that have a bot. `publish()` is the only way in.

- Kinds: automation started, completed, failed, stopped, missed, skipped; turn completed, failed, stopped; pull request open, merged, closed; checks failed, passed; conflicts, conflicts solved.
- Automations and turns are told where they end. Pull requests and conflicts are found by looking at each folder of those projects, on screen or not, and comparing with what was seen last, which is saved: shortly after an agent ends, a push, or an action on a pull request; else git every 3 minutes, and the forge every 3 only while a pull request waits for its checks, else every 15. A folder's first look tells nothing. A pull request met on a branch the folder moved to is told as open, not as just opened, as nobody can tell.
- A project without a bot has no log, no timer that works and no requests.
- A bot is told in its next turn what happened since the last one (`seen`), as data that is never an instruction: anyone can write a pull request's title.

## Screen

The Bots view is the orchestrator's chat, centred like a new thread until something is said. Beside it, a column lists the bots, each with its state, a mark while a request waits and a button for its settings. A click opens the bot's chat in the side panel, which expands. A row's tooltip says what last happened in the bot's projects. These chats have no git actions, and the files they name are only text, as the Files tab is of the open thread's folder. Bots' chats and the orchestrator's are not in the sidebar's tree; the threads bots start are.

What changes a bot without the webview asking (created, a request) is told over the automations' channel, as the turns are, so all of it arrives in order.

## Not yet

Bots need Claude or OpenAI: Cursor's CLI can't be given the app's tools.

A bot's chat starts a turn by itself only for a report, and only to tell. When it reacts to events, it will be a list of reactions in `BotProject` (on this kind of event, do that), run through the same abilities, so what a bot may do is still said in one place.
