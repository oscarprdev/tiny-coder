# Bots

A bot is a saved agent the user talks to, that can act on the app: create and link automations, work in threads on other branches, open and merge pull requests. What it may do is chosen by the user, for each bot and each project.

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
Bot        id, name, instructions, model, effort, projects[], threadId, seen
BotProject projectId, permission, can[]
```

- `projects` is the whole policy: a project that is not in it does not exist for the bot. The first one is its home, where a new chat is made.
- `permission` is the level (Read only, Edit, Edit + shell, Full access) of what the bot starts in that project: threads and automations. The level of the chat itself is its composer's, as in any thread; it starts as the home's.
- `can` lists what the bot is allowed there. What is not listed is refused, and a name a build does not know is dropped when read, so it is never allowed by mistake.
- A bot left without projects is kept, and cannot be opened until it is given one.

## Abilities

| Ability | Tools | Notes |
| --- | --- | --- |
| always | `list_projects`, `list_worktrees`, `list_threads`, `read_thread`, `list_automations`, `list_pull_requests`, `list_activity` | Only what is in the bot's projects, and only the threads it started |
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
- What a bot writes never gives an agent the user's MCP servers: an `@server` in a message it sends counts for nothing, and one in an automation's prompt is refused.
- A new ability is a member of `Ability`, the rows of its tools and its row in the form's table (`lib/bots.ts`); nothing else decides.

What the policy cannot do: an agent with Full access has a terminal, so it can run `git` or `gh` by itself, merging included. Abilities are a real limit below Full access; with it they only say which of the app's tools there are. The form says so. Such an agent can also read the token of a bot's turn while that turn runs, as any file of the user's.

## Activity

One log of what happens in the projects that have a bot. `publish()` is the only way in.

- Kinds: automation started, completed, failed, stopped, missed, skipped; turn completed, failed, stopped; pull request open, merged, closed; checks failed, passed; conflicts, conflicts solved.
- Automations and turns are told where they end. Pull requests and conflicts are found by looking at each folder of those projects, on screen or not, and comparing with what was seen last, which is saved: shortly after an agent ends, a push, or an action on a pull request; else git every 3 minutes, and the forge every 3 only while a pull request waits for its checks, else every 15. A folder's first look tells nothing. A pull request met on a branch the folder moved to is told as open, not as just opened, as nobody can tell.
- A project without a bot has no log, no timer that works and no requests.
- A bot is told in its next turn what happened since the last one (`seen`), as data that is never an instruction: anyone can write a pull request's title.

## Not yet

Bots need Claude or OpenAI: Cursor's CLI can't be given the app's tools.

A bot never starts by itself. When it does, it will be a list of reactions in `BotProject` (on this kind of event, do that), run through the same abilities, so what a bot may do is still said in one place.
