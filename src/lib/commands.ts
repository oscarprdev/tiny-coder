// The only file that knows command names.
import { Channel } from "@tauri-apps/api/core";
import { call } from "./ipc";
import type {
  ActionEnd,
  ActivityEvent,
  Bot,
  BotChat,
  BotInput,
  CustomAction,
  AttachmentInfo,
  AttachmentPreview,
  Automation,
  AutomationEvent,
  AutomationInput,
  BranchChanges,
  CodeSelection,
  CommentSelection,
  ConnectionStatus,
  Conversation,
  Definition,
  FontFamily,
  Forge,
  Permission,
  PipelineGroup,
  PipelineRun,
  PullAction,
  PullEdit,
  PullField,
  RunAction,
  DeviceFlowInfo,
  DirEntry,
  FileDiff,
  FileContent,
  FileMatch,
  GitOverview,
  GitSnapshot,
  LinkInfo,
  LoginResult,
  McpServer,
  McpServers,
  McpSignInResult,
  MergeMethod,
  Message,
  ModelInfo,
  PlanUsage,
  Profile,
  Project,
  Provider,
  ProviderStatus,
  NewPullRequest,
  PullCommit,
  PullRequest,
  PullRequestDetails,
  PullRequestOptions,
  PullRequestPlan,
  SendMessageResult,
  SummarizeResult,
  SignInResult,
  Skill,
  TextMatch,
  ThreadSummary,
  TurnEvent,
  UsageStats,
  Workspace,
  Worktree,
} from "./types";

// Workspace
export const getWorkspace = () => call<Workspace>("get_workspace");
export const openProject = () => call<Project | null>("open_project");
export const removeProject = (projectId: string) => call<void>("remove_project", { projectId });

// Worktrees
/** Fetches what a new worktree starts from, so creating it right after does not wait for the network. */
export const prepareWorktree = (projectId: string) => call<void>("prepare_worktree", { projectId });
export const createWorktree = (projectId: string, name: string) =>
  call<Worktree>("create_worktree", { projectId, name });
/** Rejects with kind `needsForce` when the worktree has uncommitted work and `force` is off. */
export const removeWorktree = (worktreeId: string, force: boolean) =>
  call<void>("remove_worktree", { worktreeId, force });

// Branches (shared by a project's folder and worktrees, so these take the project id)
/** Resolves to the new name. */
export const renameBranch = (projectId: string, from: string, to: string) =>
  call<string>("rename_branch", { projectId, from, to });
/** Rejects with kind `needsForce` for unmerged commits when `force` is off. */
export const deleteBranch = (projectId: string, branch: string, force: boolean) =>
  call<void>("delete_branch", { projectId, branch, force });

// MCP servers
/** As last known: it asks none of them. */
export const mcpServers = () => call<McpServers>("mcp_servers");
export const mcpConnectKey = (id: string, key: string) => call<McpServer>("mcp_connect_key", { id, key });
/** Waits for the browser. `client` is null for the OAuth client given before. */
export const mcpConnectGoogle = (id: string, client: { id: string; secret: string } | null) =>
  call<McpSignInResult>("mcp_connect_google", {
    id,
    clientId: client?.id ?? null,
    clientSecret: client?.secret ?? null,
  });
export const mcpCancelGoogle = () => call<void>("mcp_cancel_google");
/** `key` is empty for a server that takes none. */
export const mcpAdd = (title: string, url: string, key: string) => call<McpServer>("mcp_add", { title, url, key });
export const mcpCheck = (id: string) => call<McpServer>("mcp_check", { id });
/** Disconnects a server; one of the user's is deleted. */
export const mcpRemove = (id: string) => call<void>("mcp_remove", { id });

// Custom actions
export const listCustomActions = () => call<CustomAction[]>("list_custom_actions");
/** Creates an action when `id` is null, else changes that one. */
export const saveCustomAction = (id: string | null, title: string, command: string) =>
  call<CustomAction>("save_custom_action", { id, title, command });
export const deleteCustomAction = (id: string) => call<void>("delete_custom_action", { id });
export const runCustomAction = (projectId: string, id: string) =>
  call<ActionEnd>("run_custom_action", { projectId, id });
export const stopCustomAction = (projectId: string, id: string) =>
  call<void>("stop_custom_action", { projectId, id });

// Threads
/** The thread works on whatever branch its folder or worktree has checked out. */
/** What a new thread starts with when it takes over a message queued in another. */
export interface Takeover {
  fromThreadId: string;
  model: string;
  effort: string;
  permission: Permission;
}
export const createThread = (projectId: string, worktreeId: string | null, takeover?: Takeover) =>
  call<ThreadSummary>("create_thread", { projectId, worktreeId, takeover });
export const renameThread = (threadId: string, title: string) =>
  call<ThreadSummary>("rename_thread", { threadId, title });
export const deleteThread = (threadId: string) => call<void>("delete_thread", { threadId });
export const getThreadMessages = (threadId: string) => call<Message[]>("get_thread_messages", { threadId });
export const setThreadModel = (threadId: string, model: string) =>
  call<ThreadSummary>("set_thread_model", { threadId, model });
/** Opens the native file picker (at most `limit` files). Resolves to nothing when cancelled. */
export const pickAttachments = (limit: number) => call<AttachmentInfo[]>("pick_attachments", { limit });
export const setThreadEffort = (threadId: string, effort: string) =>
  call<ThreadSummary>("set_thread_effort", { threadId, effort });
export const setThreadPermission = (threadId: string, permission: Permission) =>
  call<ThreadSummary>("set_thread_permission", { threadId, permission });
/** Stops the thread's running turn, or only its parallel run `runId`; the reply so far is saved with a "Stopped" line. */
export const stopTurn = (threadId: string, runId: string | null = null) => call<void>("stop_turn", { threadId, runId });

/** Freezes a parallel run, or lets it go on. Resolves to whether it is paused: false for one that is over. */
export const pauseRun = (threadId: string, runId: string, paused: boolean) => call<boolean>("pause_run", { threadId, runId, paused });
/** The `clean` command: drops the thread's messages and agent session. */
export const cleanThread = (threadId: string) => call<ThreadSummary>("clean_thread", { threadId });
/** The `summarize` command: runs `/compact` in the thread's session; `onEvent` gets the text as it is written. */
export const summarizeThread = (
  threadId: string,
  model: string,
  effort: string,
  permission: Permission,
  onEvent: (event: TurnEvent) => void,
) => {
  const events = new Channel<TurnEvent>();
  events.onmessage = onEvent;
  return call<SummarizeResult>("summarize_thread", { request: { threadId, model, effort, permission }, onEvent: events });
};
/** What an attachment card shows for a file id; the file itself stays in Rust. */
export const previewAttachment = (id: string) => call<AttachmentPreview>("preview_attachment", { id });
/** What `send_message` and `run_parallel` take: a message and how the agent runs it. */
export interface SendRequest {
  threadId: string;
  text: string;
  model: string;
  effort: string;
  permission: Permission;
  attachmentIds: string[];
  references: CodeSelection[];
  comments: CommentSelection[];
}

const sendArgs = (request: SendRequest, onEvent: (event: TurnEvent) => void) => {
  const events = new Channel<TurnEvent>();
  events.onmessage = onEvent;
  const references = request.references.map(({ path, startLine, endLine, removed, text }) => ({ path, startLine, endLine, removed, text }));
  return { request: { ...request, references }, onEvent: events };
};

/** Saves the message, then runs the turn; `onEvent` gets the reply text while it is written. */
export const sendMessage = (request: SendRequest, onEvent: (event: TurnEvent) => void) =>
  call<SendMessageResult>("send_message", sendArgs(request, onEvent));
/** The same next to the thread's turn, by an agent of its own; `runId` is new in the thread. */
export const runParallel = (request: SendRequest, runId: string, onEvent: (event: TurnEvent) => void) =>
  call<SendMessageResult>("run_parallel", { ...sendArgs(request, onEvent), runId });

// Automations
export const listAutomations = () => call<Automation[]>("list_automations");
/** Creates an automation when `id` is null, else changes that one. */
export const saveAutomation = (id: string | null, input: AutomationInput) =>
  call<Automation>("save_automation", { id, input });
/** Also stops its running turn. */
/** The built-in templates that are, or were, an automation. */
export const listRegisteredTemplates = () => call<string[]>("list_registered_templates");
/** Null when the template was registered before, whatever became of its automation. */
export const registerAutomationTemplate = (template: string, input: AutomationInput) =>
  call<Automation | null>("register_automation_template", { template, input });
/** Returns the ids of the threads it deleted, those the automation made. */
export const deleteAutomation = (id: string) => call<string[]>("delete_automation", { id });
export const setAutomationPaused = (id: string, paused: boolean) =>
  call<Automation>("set_automation_paused", { id, paused });
/** Sets the automations that run after this one, in order. */
export const setAutomationLinks = (id: string, links: string[]) =>
  call<Automation>("set_automation_links", { id, links });
/** Resolves once the run is started; `stopTurn` on its thread stops it. */
export const runAutomation = (id: string) => call<Automation>("run_automation", { id });
/** `onEvent` hears what Rust does with automations on its own, until the next watch. */
export const automationsWatch = (onEvent: (event: AutomationEvent) => void) => {
  const events = new Channel<AutomationEvent>();
  events.onmessage = onEvent;
  return call<void>("automations_watch", { onEvent: events });
};

// Profile
export const getProfile = () => call<Profile>("get_profile");
export const updateProfile = (name: string, email: string) => call<Profile>("update_profile", { name, email });

// GitHub and GitLab
export const connectorStatus = (forge: Forge) => call<ConnectionStatus>("connector_status", { forge });
export const connectorConnectToken = (forge: Forge, host: string, token: string) =>
  call<ConnectionStatus>("connector_connect_token", { forge, host, token });
/** Connects with the sign-in the forge's CLI has for the host. */
export const connectorConnectCli = (forge: Forge, host: string) =>
  call<ConnectionStatus>("connector_connect_cli", { forge, host });
export const connectorSignInStart = (forge: Forge, host: string) =>
  call<DeviceFlowInfo>("connector_sign_in_start", { forge, host });
export const connectorSignInWait = (forge: Forge) => call<SignInResult>("connector_sign_in_wait", { forge });
export const connectorSignInCancel = (forge: Forge) => call<void>("connector_sign_in_cancel", { forge });
export const connectorSignInOpen = (forge: Forge) => call<void>("connector_sign_in_open", { forge });
export const connectorOpenTokenPage = (forge: Forge, host: string) =>
  call<void>("connector_open_token_page", { forge, host });
export const connectorDisconnect = (forge: Forge) => call<ConnectionStatus>("connector_disconnect", { forge });

// Fonts
/** The families installed on this machine, cached for a minute in Rust. */
export const listFonts = () => call<FontFamily[]>("list_fonts");

// AI
export const listModels = () => call<ModelInfo[]>("list_models");
/** Asks one provider for its models now, or all of them (throttled in Rust). Resolves to the whole list after it. */
export const refreshModels = (provider?: Provider) => call<ModelInfo[]>("refresh_models", { provider });
/** The tokens every turn of the app used, per model. */
export const getUsage = () => call<UsageStats>("get_usage");
/** The subscription's limits from a provider's CLI; null when it can't say. */
export const getPlanUsage = (provider: Provider) => call<PlanUsage | null>("get_plan_usage", { provider });
export const providerStatus = (provider: Provider) => call<ProviderStatus>("provider_status", { provider });
/** Opens the browser sign-in and resolves when it ends. */
export const providerLogin = (provider: Provider) => call<LoginResult>("provider_login", { provider });
/** Ends a sign-in that is still waiting: `providerLogin` resolves with `cancelled`. */
export const providerCancelLogin = (provider: Provider) => call<void>("provider_cancel_login", { provider });
export const providerLogout = (provider: Provider) => call<ProviderStatus>("provider_logout", { provider });
/** Details of a GitHub link; null for any other URL. Rejects when GitHub can't be read. */
/** Opens an http(s) link in the default browser. */
export const openLink = (url: string) => call<void>("open_link", { url });
export const linkInfo = (url: string) => call<LinkInfo | null>("link_info", { url });

// Git
/** The branch and its state only; `gitSnapshot` also reads the changes. */
export const gitOverview = (projectId: string) => call<GitOverview>("git_overview", { projectId });
export const gitSnapshot = (projectId: string) => call<GitSnapshot>("git_snapshot", { projectId });
/** `onChange` hears that the folder's changes may have, until `gitUnwatch` or the next watch. */
export const gitWatch = (projectId: string, onChange: Channel<null>) =>
  call<void>("git_watch", { projectId, onChange });
export const gitUnwatch = () => call<void>("git_unwatch");
/** The pull requests opened from `branch`; empty without a GitHub or GitLab remote. Rejects when it can't be read. */
export const gitPullRequests = (projectId: string, branch: string) =>
  call<PullRequest[]>("git_pull_requests", { projectId, branch });
/** The pull request that merged the checked-out `branch`; null when it has work that is not merged. */
export const gitMergedPull = (projectId: string, branch: string) =>
  call<number | null>("git_merged_pull", { projectId, branch });
/** What a pull request from the checked-out `branch` would start from, or why there can't be one. */
export const gitPullRequestPlan = (projectId: string, branch: string) =>
  call<PullRequestPlan>("git_pull_request_plan", { projectId, branch });
/** What a pull request from the checked-out `branch` into `base` would carry; null when they can't be compared here. */
export const gitBranchChanges = (projectId: string, branch: string, base: string) =>
  call<BranchChanges | null>("git_branch_changes", { projectId, branch, base });
/** Opens a pull request from the checked-out `branch`, pushing it first when needed. Resolves to what couldn't be set once it was open. */
export const gitCreatePullRequest = (projectId: string, branch: string, pull: NewPullRequest) =>
  call<string | null>("git_create_pull_request", { projectId, branch, pull });
/** A pull request on its own, whatever branch is checked out. */
export const gitPullRequestDetails = (projectId: string, number: number) =>
  call<PullRequestDetails>("git_pull_request_details", { projectId, number });
/** The commits of a pull request, oldest first. GitHub lists 250 at most. */
export const gitPullRequestCommits = (projectId: string, number: number) =>
  call<PullCommit[]>("git_pull_request_commits", { projectId, number });
/** What one commit of a pull request changed. */
export const gitCommitDiff = (projectId: string, number: number, sha: string) =>
  call<FileDiff[]>("git_commit_diff", { projectId, number, sha });
/** The people, labels and branches a pull request's fields can be set to. */
export const gitPullRequestOptions = (projectId: string) =>
  call<PullRequestOptions>("git_pull_request_options", { projectId });
export const gitEditPullRequest = (projectId: string, number: number, edit: PullEdit) =>
  call<void>("git_edit_pull_request", { projectId, number, edit });
/** Adds a reviewer, an assignee or a label, or takes it off. */
export const gitSetPullRequestField = (projectId: string, number: number, field: PullField, name: string, on: boolean) =>
  call<void>("git_set_pull_request_field", { projectId, number, field, name, on });
/** Everything written on a pull request. Needs its forge connected. */
export const gitConversation = (projectId: string, number: number) =>
  call<Conversation>("git_conversation", { projectId, number });
/** Writes on a pull request: a reply in `thread`, else a comment of its own. Resolves to what to tell the user when nobody else can read it yet. */
export const gitComment = (projectId: string, number: number, body: string, thread: string | null) =>
  call<string | null>("git_comment", { projectId, number, body, thread });
export const gitResolveThread = (projectId: string, number: number, thread: string, resolved: boolean) =>
  call<void>("git_resolve_thread", { projectId, number, thread, resolved });
export const gitPullRequestAction = (projectId: string, number: number, action: PullAction) =>
  call<void>("git_pull_request_action", { projectId, number, action });
/** Merges a pull request, unless its last commit is no longer `sha`. */
export const gitMergePullRequest = (projectId: string, number: number, method: MergeMethod, sha: string) =>
  call<void>("git_merge_pull_request", { projectId, number, method, sha });
/** The checks of a pull request's last commit. */
/** What ran for each commit of a pull request, newest first. */
export const gitPipelines = (projectId: string, number: number) => call<PipelineRun[]>("git_pipelines", { projectId, number });

/** The checks of one commit, with the steps of their jobs. */
export const gitPipeline = (projectId: string, number: number, sha: string) =>
  call<PipelineGroup[]>("git_pipeline", { projectId, number, sha });
export const gitRunAction = (projectId: string, action: RunAction) => call<void>("git_run_action", { projectId, action });
export const gitSwitchBranch = (projectId: string, branch: string) =>
  call<void>("git_switch_branch", { projectId, branch });
export const gitCreateBranch = (projectId: string, name: string) =>
  call<void>("git_create_branch", { projectId, name });
// Commit, pull, push and rebase act on the checked-out branch and fail if `branch` is not it.
export const gitCommit = (projectId: string, branch: string, message: string) =>
  call<void>("git_commit", { projectId, branch, message });
export const gitPull = (projectId: string, branch: string) => call<void>("git_pull", { projectId, branch });
/** Checks out the default branch, up to date with `origin`. */
export const gitSyncDefault = (projectId: string) => call<void>("git_sync_default", { projectId });
export const gitPush = (projectId: string, branch: string) => call<void>("git_push", { projectId, branch });
export const gitForcePush = (projectId: string, branch: string) =>
  call<void>("git_force_push", { projectId, branch });
export const gitRebase = (projectId: string, branch: string, onto: string) =>
  call<void>("git_rebase", { projectId, branch, onto });
export const gitDiscardFile = (projectId: string, path: string) =>
  call<void>("git_discard_file", { projectId, path });

// Files
export const listDir = (projectId: string, path: string) => call<DirEntry[]>("list_dir", { projectId, path });
export const readFile = (projectId: string, path: string) => call<FileContent>("read_file", { projectId, path });
export const revealInFinder = (projectId: string, path: string) =>
  call<void>("reveal_in_finder", { projectId, path });
export const writeFile = (projectId: string, path: string, content: string) =>
  call<void>("write_file", { projectId, path, content });
export const createFile = (projectId: string, path: string) => call<void>("create_file", { projectId, path });
export const createFolder = (projectId: string, path: string) => call<void>("create_folder", { projectId, path });
export const renamePath = (projectId: string, from: string, to: string) =>
  call<void>("rename_path", { projectId, from, to });
export const deletePath = (projectId: string, path: string) => call<void>("delete_path", { projectId, path });

// Search
export const searchFiles = (projectId: string, query: string) =>
  call<FileMatch[]>("search_files", { projectId, query });
export const searchText = (projectId: string, query: string) =>
  call<TextMatch[]>("search_text", { projectId, query });
/** The files each of `names` may mean, a list per name. */
export const locateFiles = (projectId: string, names: string[]) =>
  call<string[][]>("locate_files", { projectId, names });

/** Where what was clicked in an open file is declared. `text` is the file as the editor has it. */
export const findDefinition = (
  projectId: string,
  lookup: { path: string; text: string; line: number; name: string | null; candidates: string[] },
) => call<Definition[]>("find_definition", { projectId, ...lookup });

// Skills
/** The skills the provider of `model` offers in a folder (project or worktree id). */
export const listSkills = (projectId: string, model: string) => call<Skill[]>("list_skills", { projectId, model });
/** `listSkills` once the provider's CLI was asked for its built-in ones again (throttled). */
export const refreshSkills = (projectId: string, model: string) => call<Skill[]>("refresh_skills", { projectId, model });
/** A skill's markdown without its frontmatter (a built-in one's description); the global one when two share the name. */
export const readSkill = (projectId: string, model: string, name: string) =>
  call<string>("read_skill", { projectId, model, name });

// Terminal
export type TerminalMessage = ArrayBuffer | number[] | { exit: true };

/** `input` is typed at the shell's first prompt, not run. */
export const terminalOpen = (
  projectId: string,
  cols: number,
  rows: number,
  input: string | undefined,
  onOutput: Channel<TerminalMessage>,
) => call<number>("terminal_open", { projectId, cols, rows, input, onOutput });
export const terminalWrite = (id: number, data: string) => call<void>("terminal_write", { id, data });
export const terminalResize = (id: number, cols: number, rows: number) =>
  call<void>("terminal_resize", { id, cols, rows });
export const terminalClose = (id: number) => call<void>("terminal_close", { id });

export const listBots = () => call<Bot[]>("list_bots");
/** Creates a bot when `id` is null, else changes that one and its chat. */
export const saveBot = (id: string | null, input: BotInput) => call<BotChat>("save_bot", { id, input });
/** The bot with its chat, made when it has none. */
export const openBot = (id: string) => call<BotChat>("open_bot", { id });
/** The orchestrator and its chat, both made if they aren't there; `model` and `effort` count only then. */
export const openOrchestrator = (model: string, effort: string) => call<BotChat>("open_orchestrator", { model, effort });
/** Gives the bot what was asked for it, or drops the request. `thread` is its chat when that changed. */
export const answerBotRequest = (botId: string, requestId: string, allow: boolean) =>
  call<BotChat>("answer_bot_request", { botId, requestId, allow });
/** Only the bot: its chat is deleted apart. */
export const deleteBot = (id: string) => call<void>("delete_bot", { id });
export const listActivity = (projectId: string) => call<ActivityEvent[]>("list_activity", { projectId });
/** Says on `onEvent` what happens from now on, until the next watch. */
export const activityWatch = (onEvent: (event: ActivityEvent) => void) => {
  const events = new Channel<ActivityEvent>();
  events.onmessage = onEvent;
  return call<void>("activity_watch", { onEvent: events });
};
