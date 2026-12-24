// Mirrors src-tauri/src/models.rs. Keep both sides in lockstep.

/** What the agent may do on a turn. Claude only. */
export type Permission = "readOnly" | "edit" | "editShell" | "full";

export interface Project {
  id: string;
  name: string;
  path: string;
  addedAt: number;
}

export interface Worktree {
  id: string;
  projectId: string;
  /** The branch it was created for. */
  name: string;
  path: string;
  createdAt: number;
}

/** A command of the user's own, run from the overview's Quick actions. */
export interface CustomAction {
  id: string;
  title: string;
  command: string;
}

/** How a run of a custom action ended, unless it failed. */
export type ActionEnd = "finished" | "stopped";

/** Where git, files and terminals run: a project folder or one of its worktrees. Its id works in every command. */
export type Root = Pick<Project, "id" | "name" | "path">;

export interface ThreadSummary {
  id: string;
  projectId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Null when the thread lives in the project folder itself. */
  worktreeId: string | null;
  /** The automation that made it, null for the user's own. */
  automationId: string | null;
  /** The bot whose chat it is, or that started it. */
  botId: string | null;
  messageCount: number;
  /** Model alias chosen for this thread, if any. */
  model: string | null;
  /** Effort level chosen for this thread, if any. */
  effort: string | null;
  /** Permission level chosen for this thread; missing or null counts as `edit`. */
  permission?: Permission | null;
  /** The model the last turn ran with; differs from `model` after the picker changed. */
  turnModel: string | null;
}

export interface Workspace {
  projects: Project[];
  worktrees: Worktree[];
  threads: ThreadSummary[];
}

/**
 * `model` is a divider: the text is the name of the model the thread switched to.
 * `summary` is a divider too: "Summarizing thread..." while `/compact` runs, then "Summarized thread".
 * `step` is one thing the agent did while working (see `ToolStep`).
 */
export type MessageRole = "user" | "assistant" | "activity" | "model" | "summary" | "step";

export type StepKind = "read" | "edit" | "write" | "run" | "search" | "web" | "agent" | "thought" | "other";

/** One tool call of a turn: what the agent did and how it went. */
export interface ToolStep {
  id: string;
  kind: StepKind;
  /** The tool's own name ("Bash", an MCP tool...). */
  name: string;
  /** What it acted on: a path, command, pattern, query or URL. */
  target: string;
  /** An edit's removed text. */
  oldText?: string | null;
  /** An edit's added text, or a written file's content. */
  newText?: string | null;
  /** What it returned, clipped; unset while it runs. */
  output?: string | null;
  isError: boolean;
  /** How long it took. */
  durationMs?: number | null;
  /** The sub-agent call this step ran in (the id of its `agent` step); unset on the main thread. */
  parentId?: string | null;
  /** A second piece of context: a command's description, a sub-agent's type, where a search looked. */
  detail?: string | null;
  /** How much a sub-agent has done, updated while it works. */
  progress?: StepProgress | null;
  /** What a sub-agent was asked to do. */
  prompt?: string | null;
  /** Something a sub-agent said. Such a step has no tool call. */
  text?: string | null;
  /** The agent's checklist. Set only on the turn's one checklist step, which has no tool call. */
  tasks?: SubTask[] | null;
  /** The skill the agent loaded, on the step that loads one. */
  skill?: string | null;
  /** The model it was loaded for, which tells whose skill it is. Unset for one of Claude's. */
  skillModel?: string | null;
}

/** How much a sub-agent has done so far. */
export interface StepProgress {
  toolUses: number;
  tokens: number;
}

export type SubTaskStatus = "pending" | "inProgress" | "completed";

/** One line of the agent's checklist. */
export interface SubTask {
  id: string;
  title: string;
  status: SubTaskStatus;
  /** How the agent words the task while on it; missing in older saves. */
  active?: string | null;
}

/** Code sent with a message: a file and a span of lines. */
export interface CodeRef {
  /** Relative to the thread's folder. */
  path: string;
  startLine: number;
  endLine: number;
  /** The lines are old-file numbers of removed lines. */
  removed: boolean;
}

/** A reference waiting in the composer: the span plus the selected code, which only the agent gets. */
export interface CodeSelection extends CodeRef {
  id: string;
  text: string;
}

/** A pull request comment sent with a message: enough to name it and find it again. */
export interface CommentRef {
  /** The pull request's number. */
  number: number;
  /** The forge's id of the comment. */
  commentId: string;
  author: string;
  /** Where it was written; unset for GitHub. */
  forge?: Forge;
  /** The file it was written on, unset for one about the whole pull request. */
  path?: string | null;
  line?: number | null;
}

/** A comment waiting in the composer: what is saved, plus what only the agent gets. */
export interface CommentSelection extends CommentRef {
  /** The pull request's branch. */
  branch: string;
  /** The code changed since it was written. */
  outdated: boolean;
  /** The line is an old-file number of removed code. */
  removed: boolean;
  /** The diff it was written on, down to the commented line. Empty without one. */
  diff: string;
  /** The whole conversation, oldest first. */
  messages: { author: string; body: string }[];
}

export interface Message {
  id: string;
  role: MessageRole;
  text: string;
  createdAt: number;
  references: CodeRef[];
  /** Pull request comments sent with a user message. Missing without any. */
  comments?: CommentRef[];
  /** Files sent with a user message; their cards read the preview from disk by id. */
  attachments: AttachmentInfo[];
  /** The tool call of a `step` message. */
  step?: ToolStep | null;
  /** How long the turn ran; set on the last message it saved. */
  durationMs?: number | null;
  /** The id of the model a `model` message switched to. The older ones only have its name. */
  model?: string | null;
  /** The parallel run it belongs to: the message the user ran in parallel, and all that run saved. */
  run?: string | null;
  /** The bot that wrote a user message. */
  botId?: string | null;
}

/** A file picked for the message being written; Rust keeps it until the message is sent. */
export interface AttachmentInfo {
  id: string;
  name: string;
  size: number;
}

/** What an attachment card shows, read in Rust by id. */
export type AttachmentPreview =
  | { kind: "image"; dataUrl: string }
  | { kind: "text"; excerpt: string }
  | { kind: "other" }
  | { kind: "missing" };

export interface SendMessageResult {
  thread: ThreadSummary;
  messages: Message[];
  /** The agent ended the turn itself: it was not stopped and did not fail. */
  completed: boolean;
}

export interface SummarizeResult {
  thread: ThreadSummary;
  completed: boolean;
}

/**
 * Live progress of a turn. `reset` drops the text so far (the agent started a new message);
 * `text` is a finished text block, which becomes a message of its own; `tasks` is the whole
 * checklist each time; `notice` says why nothing is coming right now.
 */
export type TurnEvent =
  | { kind: "delta"; text: string }
  | { kind: "reset" }
  | { kind: "text"; text: string }
  | { kind: "step"; step: ToolStep }
  | { kind: "stepResult"; id: string; output: string; isError: boolean; durationMs?: number | null }
  | { kind: "stepProgress"; id: string; progress: StepProgress }
  | { kind: "tasks"; tasks: SubTask[] }
  | { kind: "notice"; text: string };

/** Which ended runs the user is notified of. */
export type AutomationNotify = "all" | "failures" | "none";

export type RunTrigger = "schedule" | "manual";

/** `missed`: its time passed while nothing could run it. */
export type RunStatus = "running" | "completed" | "failed" | "stopped" | "missed" | "skipped";

/** One run of an automation, or one that did not happen. */
export interface AutomationRun {
  id: string;
  trigger: RunTrigger;
  status: RunStatus;
  scheduledAt: number | null;
  startedAt: number;
  endedAt: number | null;
  threadId: string | null;
  /** The folder it is in. Absent in runs saved before there were several: read it with `runFolder`. */
  projectId?: string;
  worktreeId?: string;
  /** Of a step: the head's run it follows. Absent in a head's or a lone one. */
  workflowRunId?: string;
  /** What the agent answered (clipped), or why it failed or did not run. */
  detail: string | null;
}

/** A folder an automation runs in: a project's own, or one of its worktrees. */
export interface AutomationTarget {
  projectId: string;
  worktreeId: string | null;
  /** The thread the runs go on in there. */
  threadId: string | null;
}

/** What the user sets of an automation. */
export type AutomationBranch = "current" | "new";

export interface AutomationInput {
  name: string;
  prompt: string;
  /** Five fields: minute, hour, day of month, month, day of week. */
  cron: string;
  /** The IANA name of the zone the schedule is read in. */
  timezone: string;
  /** The first folder it runs in; `targetsOf` has them all. */
  projectId: string;
  worktreeId: string | null;
  /** Every run goes on in the same thread instead of starting one. */
  reuseThread: boolean;
  /** `main`: the project's folder while it is on its default branch. `new`: a worktree per run. */
  branch: AutomationBranch;
  /** The thread the runs go on in there; null until the first run makes it. */
  threadId: string | null;
  /** The folders after the first, one per project. Rust leaves it out when there are none. */
  moreTargets?: AutomationTarget[];
  model: string;
  effort: string;
  permission: Permission;
  notify: AutomationNotify;
  /** What the UI calls Draft, else Ready. Counts only on create: a saved one changes it apart. */
  paused: boolean;
  /**
   * The automations that run after it, in order, in its thread. Absent when there are none. Count only
   * on create: a saved one's are set apart.
   */
  links?: string[];
}

/** Where an automation runs. */
export type AutomationPlace = Pick<AutomationInput, "projectId" | "worktreeId" | "threadId" | "moreTargets" | "branch" | "reuseThread">;

/** A prompt that runs by itself on a schedule. */
export interface Automation extends AutomationInput {
  id: string;
  /**
   * Never Rust's: `placeAll` gives it to a linked one, whose place then is its workflow's, with the
   * one of its own, which is what Rust saves.
   */
  own?: AutomationPlace;
  createdAt: number;
  updatedAt: number;
  /** Null while a draft. */
  nextRunAt: number | null;
  /** Newest first. */
  runs: AutomationRun[];
  /** The built-in template it was registered from; absent in the user's own. */
  template?: string;
}

/**
 * What Rust does with automations on its own. A run sends `changed`, again once its thread has a
 * turn, `turnStarted`, its `turn`s, `turnEnded` and `changed`; `turnEnded` has no `thread` when the
 * turn could not be saved. A workflow's steps go on in the same turn: `turnEnded` says it
 * `continues`, the next step is `changed`, and then has its own `turnStarted` to `turnEnded`.
 */
export type AutomationEvent =
  | { kind: "changed"; automation: Automation }
  | { kind: "removed"; ids: string[] }
  /** A bot made one. */
  | { kind: "worktreeAdded"; worktree: Worktree }
  /** Rust changed a bot, or made it. */
  | { kind: "botChanged"; bot: Bot }
  // `automationId` is null for a turn a bot started.
  | { kind: "turnStarted"; automationId: string | null; worktree: Worktree | null; thread: ThreadSummary; messages: Message[] }
  | { kind: "turn"; threadId: string; event: TurnEvent }
  | {
      kind: "turnEnded";
      automationId: string | null;
      thread: ThreadSummary | null;
      threadId: string;
      messages: Message[];
      completed: boolean;
      /** The next step of a workflow starts in the thread: it is still at work. */
      continues: boolean;
    };

// ---------- Bots ----------

/** Something a bot is allowed to do besides reading. */
export type Ability =
  | "worktrees"
  | "threads"
  | "automations"
  | "schedule"
  | "openPullRequests"
  | "mergePullRequests"
  | "fixConflicts";

/** What a bot may do in one project. */
export interface BotProject {
  projectId: string;
  /** The level of what it starts there. */
  permission: Permission;
  can: Ability[];
}

export interface BotInput {
  name: string;
  instructions: string;
  model: string;
  effort: string;
  /** The first one is its home, where a new chat is made. */
  projects: BotProject[];
  /** MCP servers its own turns always have. Left out, saving clears them. */
  servers: string[];
}

/** Access asked for a bot, which only the user gives. */
export type BotAccess =
  | { kind: "project"; projectId: string }
  | { kind: "ability"; projectId: string; ability: Ability }
  | { kind: "permission"; projectId: string; permission: Permission }
  | { kind: "server"; serverId: string };

export interface BotRequest {
  id: string;
  access: BotAccess;
  /** The reason, in the asker's words. */
  why: string;
  askedAt: number;
}

/** A saved agent the user talks to, which can act on the app. */
export interface Bot extends BotInput {
  id: string;
  /** What was asked for it and waits for an answer. */
  requests: BotRequest[];
  /** Its chat; null until it is first opened. */
  threadId: string | null;
  /** The last activity event it was told. */
  seen: number;
  createdAt: number;
  updatedAt: number;
}

/** A bot, and its chat when it has one. */
export interface BotChat {
  bot: Bot;
  thread: ThreadSummary | null;
}

export type ActivityKind =
  | "automationStarted"
  | "automationCompleted"
  | "automationFailed"
  | "automationStopped"
  | "automationMissed"
  | "automationSkipped"
  | "turnCompleted"
  | "turnFailed"
  | "turnStopped"
  | "pullRequestOpen"
  | "pullRequestMerged"
  | "pullRequestClosed"
  | "checksFailed"
  | "checksPassed"
  | "conflicts"
  | "conflictsSolved";

/** Something that happened in a project that has a bot. */
export interface ActivityEvent {
  /** Grows, never reused. */
  id: number;
  at: number;
  projectId: string;
  /** The project or the worktree it happened in. */
  folderId: string | null;
  threadId: string | null;
  automationId: string | null;
  kind: ActivityKind;
  title: string;
  detail: string | null;
  url: string | null;
}

// ---------- Links ----------

export type LinkKind = "pull" | "issue" | "commit" | "repo";

/** What the hover card shows for a link. Only the fields its kind has are set. */
export interface LinkInfo {
  kind: LinkKind;
  /** `owner/name`. */
  repo: string;
  number: number | null;
  /** Short commit hash. */
  sha: string | null;
  title: string;
  description: string | null;
  /** `open`, `closed`, `merged` or `draft`. */
  state: string | null;
  author: string | null;
  /** ISO 8601. */
  updatedAt: string | null;
  head: string | null;
  base: string | null;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
}

// ---------- Profile ----------

export interface Profile {
  name: string;
  email: string;
}

// ---------- Connections ----------

export type ConnectionMethod = "token" | "cli" | "browser";

/** The connection to GitHub or GitLab. */
export interface ConnectionStatus {
  forge: Forge;
  /** `expired`: the sign-in no longer works, or the CLI has none any more. */
  state: "connected" | "expired" | "unreachable" | "disconnected";
  method: ConnectionMethod | null;
  /** What the CLI is missing. */
  needs: "install" | "login" | null;
  /** The connected host, else the one last asked about. */
  host: string;
  login: string | null;
  name: string | null;
  /** Null when the sign-in doesn't say. */
  canWrite: boolean | null;
  /** The day a token stops working, `YYYY-MM-DD`. */
  expiresAt: string | null;
  /** Why it is not connected. */
  detail: string | null;
  /** This build has an app ID to sign in with in the browser. */
  browser: boolean;
}

/** An MCP server the agents can use, or one the app knows and is not connected. */
export interface McpServer {
  /** What a message names it by, after `@`. */
  id: string;
  name: string;
  url: string;
  /** How it knows the user: a pasted key, Google's sign-in, or not at all. */
  signIn: "key" | "google" | "none";
  /** The user added it. */
  custom: boolean;
  state: ConnectionStatus["state"];
  /** Why it can't be reached. */
  detail: string | null;
}

export interface McpServers {
  servers: McpServer[];
  /** The user already gave the OAuth client that Google's sign-in needs. */
  googleClient: boolean;
}

/** How a sign-in with Google ended. */
export interface McpSignInResult {
  outcome: SignInResult["outcome"];
  server: McpServer;
}

/** The code of a browser sign-in. */
export interface DeviceFlowInfo {
  userCode: string;
  verificationUri: string;
  /** Seconds until the code stops working. */
  expiresIn: number;
}

export interface SignInResult {
  outcome: "connected" | "denied" | "expired" | "cancelled";
  /** Set when `outcome` is `connected`. */
  status: ConnectionStatus | null;
}

// ---------- AI ----------

/** The agent CLI that runs a model. */
export type Provider = "claude" | "openai" | "cursor";

/** A font family installed on this machine, as CSS names it. */
export interface FontFamily {
  name: string;
  monospace: boolean;
}

export interface ModelInfo {
  /** What its CLI calls it, after the provider's prefix (`openai:`); Claude's have none. */
  id: string;
  name: string;
  /** What the CLI says about it, `null` when it says nothing. */
  description: string | null;
  provider: Provider;
  /** The effort levels it takes: `null` when unknown, empty when it takes none. */
  efforts: string[] | null;
  /** An older model: off until switched on in Settings. */
  overflow: boolean;
}

/** The tokens a model used: read, cached and written. */
export interface ModelUsage {
  /** The full model id the agent reports (`claude-opus-5-6`), not the alias a thread is set to. */
  model: string;
  provider: Provider;
  tokens: number;
}

/** What every turn of the app used, and when the first and the last of them ended (ms). */
export interface UsageStats {
  since: number;
  until: number;
  models: ModelUsage[];
}

/** The current session of a few hours, the week, the week for one model, or another number of days. */
export type PlanLimitKind = "session" | "weekly" | "weeklyModel" | { days: number };

export interface PlanLimit {
  kind: PlanLimitKind;
  /** The model's name, for `weeklyModel` only. */
  model: string | null;
  /** Used, 0 to 100. */
  percent: number;
  /** When it starts over, in ISO 8601. */
  resetsAt: string | null;
}

/** A model's part of this week's use on this machine, 0 to 100. */
export interface ModelShare {
  model: string;
  share: number;
}

/** What a provider's CLI says about the subscription's limits. */
export interface PlanUsage {
  plan: string | null;
  /** Empty for an account without plan limits, such as an API key. */
  limits: PlanLimit[];
  models: ModelShare[];
}

export type ProviderState = "connected" | "loggedOut" | "notInstalled";

/** Whether a provider's CLI can be used, and as whom. What its CLI doesn't say is null. */
export interface ProviderStatus {
  state: ProviderState;
  /** There is a sign-in to end. Not so when it works without one, like the user's own model provider. */
  signedIn: boolean;
  /** Who is signed in, e.g. an email. */
  account: string | null;
  /** Subscription plan as the CLI reports it, e.g. "pro". */
  plan: string | null;
  /** Why it can't be used, when the state alone doesn't tell. */
  detail: string | null;
}

/** How the browser sign-in ended. */
export type LoginOutcome = "connected" | "denied" | "expired" | "cancelled";

export interface LoginResult {
  outcome: LoginOutcome;
  status: ProviderStatus;
}

// ---------- Git ----------

/** Who holds a folder's `origin`. */
export type Forge = "github" | "gitlab";

export interface GitOverview {
  branch: string | null;
  branches: string[];
  headShort: string | null;
  /** Origin's default branch, else main or master. */
  defaultBranch: string | null;
  /** Commits on HEAD that are not pushed yet. */
  ahead: number;
  /** Whether the checked-out branch tracks a remote branch. */
  hasUpstream: boolean;
  /** Whose pull requests `origin` has; null for any other remote. */
  forge: Forge | null;
}

export type FileChangeStatus = "modified" | "added" | "deleted" | "renamed" | "untracked";
export type DiffLineKind = "context" | "add" | "remove";

export interface DiffLine {
  kind: DiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** What git says the lines are in, such as a function's first line. Often empty. */
  section: string;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  oldPath: string | null;
  status: FileChangeStatus;
  additions: number;
  deletions: number;
  binary: boolean;
  truncated: boolean;
  hunks: DiffHunk[];
}

/** Everything the app shows about a checkout, read in one go. */
export interface GitSnapshot {
  overview: GitOverview;
  /** Staged and unstaged changes to tracked files. */
  working: FileDiff[];
  /** Those plus the branch's own commits; null when it has none, so it is the same list. */
  branch: FileDiff[] | null;
  /** Files git does not track yet. They belong to both lists. */
  untracked: FileDiff[];
  /** The merge or rebase git was left halfway through in this checkout. */
  operation: GitOperation | null;
  /** The default branch, when HEAD's commits conflict with what was last fetched of it. */
  conflictsWith: string | null;
  /** Rebased or amended after it was pushed, so a plain push would be refused. */
  rewritten: boolean;
  /** Commits of `origin/<branch>` that HEAD lacks, as last fetched. */
  behind: number;
}

/** What git stops halfway on conflicts. */
export type GitOperation = "merge" | "rebase";

/** A pull request opened from a branch. */
export interface PullRequest {
  number: number;
  title: string;
  url: string;
  /** `open`, `closed`, `merged` or `draft`. */
  state: string;
  /** The checks of its last commit. Null when there are none or they can't be read. */
  checks: ChecksState | null;
  /** Whether an open one can be merged. Null for the other states, when signed out and when it can't be read. */
  merge: Mergeability | null;
  /** What was written on it. Null when signed out and when it can't be read. */
  messages: MessageCount | null;
  /** Its last commit. */
  headSha: string | null;
  /** It has something the checkout lacks: someone else pushed. Only told of listed open and draft ones. */
  newer: boolean;
}

/** How many messages a pull request has. */
export interface MessageCount {
  total: number;
  /** Code conversations nobody resolved yet. */
  unresolved: number;
}

/** A pull request read on its own: what the dialog shows and changes. */
export interface PullRequestDetails extends PullRequest {
  /** Markdown, empty without a description. */
  body: string;
  author: string;
  authorAvatar: string | null;
  authorRole: AuthorRole | null;
  /** ISO 8601. */
  createdAt: string;
  head: string;
  base: string;
  commits: number;
  files: number;
  additions: number;
  deletions: number;
  reviewers: Reviewer[];
  assignees: string[];
  labels: Label[];
  /** Signed in, so changes can be asked for. GitHub still decides. */
  canEdit: boolean;
}

/** A commit of a pull request. */
export interface PullCommit {
  sha: string;
  /** The first line of its message. */
  title: string;
  author: string;
  /** Null when its author has no GitHub account. */
  avatar: string | null;
  /** ISO 8601. */
  committedAt: string;
  url: string;
}

/** What someone is to the repository they write on; null for everyone else. */
export type AuthorRole = "owner" | "member" | "collaborator" | "contributor";

/** `requested` was asked and has not answered yet. */
export type ReviewState = "requested" | "approved" | "changesRequested" | "commented" | "dismissed";

/** Someone who reviewed a pull request or was asked to. */
export interface Reviewer {
  name: string;
  team: boolean;
  state: ReviewState;
}

export interface Label {
  name: string;
  /** Six hex digits, as GitHub gives them. */
  color: string;
}

/** What a pull request's fields can be set to. */
export interface PullRequestOptions {
  /** Who can review it or be assigned. */
  people: string[];
  labels: Label[];
  /** The branches it can merge into. */
  branches: string[];
}

/** New text for a pull request; what is missing stays as it is. */
export interface PullEdit {
  title?: string;
  body?: string;
  base?: string;
}

/** A field that holds a list, changed one name at a time. */
export type PullField = "reviewer" | "assignee" | "label";

/** Everything written on a pull request, oldest first. */
export interface Conversation {
  items: ConversationItem[];
  /** There is more than what was read. */
  truncated: boolean;
}

/** A comment, a review's summary, or a thread on a piece of code with its replies. */
export interface ConversationItem {
  /** The forge's id: the thread's, else the comment's. */
  id: string;
  /** What a review's summary came with. */
  verdict: ReviewState | null;
  /** Set for a thread on some code. */
  code: CommentedCode | null;
  resolved: boolean;
  canResolve: boolean;
  /** A reply can be written under it. */
  replies: boolean;
  /** Counts as unresolved until it is resolved. */
  resolvable: boolean;
  /** Never empty. */
  messages: PullMessage[];
}

/** The code a thread is about. */
export interface CommentedCode {
  /** From the repository's root. */
  path: string;
  /** The same file from the project's folder; null when it is outside. */
  localPath: string | null;
  /** Both null for a comment on a whole file. */
  startLine: number | null;
  endLine: number | null;
  /** The lines are old-file numbers of removed code. */
  removed: boolean;
  /** The code changed since. */
  outdated: boolean;
  /** The diff down to the commented lines, which are its last. */
  lines: DiffLine[];
}

export interface PullMessage {
  id: string;
  author: string;
  avatar: string | null;
  role: AuthorRole | null;
  bot: boolean;
  /** Written by who opened the pull request. */
  byAuthor: boolean;
  /** ISO 8601. */
  createdAt: string;
  edited: boolean;
  /** Markdown. */
  body: string;
  url: string;
}

/** What GitHub says about merging an open pull request. */
export interface Mergeability {
  state: MergeState;
  /** The ways the repository allows, never empty. */
  methods: MergeMethod[];
  base: string;
  /** The commit this was said about; merging asks for it, so nothing newer slips in. */
  headSha: string;
  /** Why it is blocked, when the forge says. */
  reason: string | null;
}

/** `unstable` can be merged, but checks that aren't required failed or still run. */
export type MergeState = "ready" | "unstable" | "blocked" | "behind" | "conflicts" | "checking";

export type MergeMethod = "merge" | "squash" | "rebase";

/** What a pull request from a branch would start from. */
export interface PullRequestPlan {
  /** Why one can't be opened; null when it can. */
  blocker: string | null;
  /** The last commit's subject. */
  title: string;
  /** The default branch. */
  base: string;
  /** The branch has to be pushed first. */
  needsPush: boolean;
}

/** What a pull request would carry. Only commits count, not uncommitted work. */
export interface BranchChanges {
  commits: number;
  files: number;
  additions: number;
  deletions: number;
}

export interface NewPullRequest {
  title: string;
  body: string;
  base: string;
  draft: boolean;
  reviewers: string[];
  assignees: string[];
  labels: string[];
}

/** A pull request's checks rolled up into one. */
export type ChecksState = "failed" | "running" | "passed";

export type PullAction = "ready" | "draft" | "close" | "reopen";

/** What can be done to a workflow run. The id is the run's, but for the one job run again. */
export type RunAction = { kind: "rerun" | "rerunFailed" | "rerunJob" | "stop"; id: number };

export type JobStatus = "queued" | "running" | "passed" | "failed" | "cancelled" | "skipped" | "manual";

export interface PipelineStep {
  name: string;
  status: JobStatus;
}

export interface PipelineJob {
  id: string;
  name: string;
  status: JobStatus;
  /** The job's page at whoever ran it. */
  url: string | null;
  startedAt: string | null;
  completedAt: string | null;
  steps: PipelineStep[];
  /** What a third-party check says about itself, in markdown. */
  summary: string | null;
  /** Set when this job can run again. */
  rerunId: number | null;
}

/** One workflow run, or the third-party checks. */
export interface PipelineGroup {
  id: string;
  name: string;
  /** Which run of its workflow it is, as GitHub counts them. */
  number: number | null;
  url: string | null;
  runId: number | null;
  canRerun: boolean;
  /** Columns of jobs; a job only needs jobs of earlier columns. */
  stages: PipelineJob[][];
}

/** Everything that ran for one commit of a pull request. */
export interface PipelineRun extends PullCommit {
  /** Who set it off. */
  by: string;
  byAvatar: string | null;
  createdAt: string | null;
  /** It ran on the pull request's last commit. */
  latest: boolean;
  /** Its jobs, without their steps and summaries. */
  groups: PipelineGroup[];
}

// ---------- Files ----------

export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

// ---------- Search ----------

export interface FileMatch {
  path: string;
  name: string;
  /** Char indexes into `path` that matched, for highlighting. */
  positions: number[];
}

export interface TextMatch {
  path: string;
  /** 1-based. */
  line: number;
  col: number;
  text: string;
}

/** A place go to definition may open. */
export interface Definition {
  path: string;
  /** 1-based. */
  line: number;
  text: string;
}

// ---------- Skills ----------

/** `global` skills live in the home folder, `project` ones in the thread's folder, `builtin` ones ship with the provider's CLI. */
export type SkillScope = "global" | "project" | "builtin";

export interface Skill {
  name: string;
  scope: SkillScope;
  /** One line; empty when the skill has none. */
  description: string;
}

export interface FileContent {
  path: string;
  content: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  language?: string;
}
