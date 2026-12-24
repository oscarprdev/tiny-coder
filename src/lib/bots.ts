// What a bot can be allowed, what is asked for it, and the words for what happens in its projects.
import type { ForgeWords } from "./forge";
import { permissionName } from "./permission.ts";
import type { Ability, ActivityKind, Bot, BotAccess, BotInput, BotProject, ThreadSummary } from "./types";

interface AbilityInfo {
  /** `{pr}` stands for what the project's forge calls a pull request. */
  name: string;
  hint: string;
  /** Off, and can't be turned on, without this one. */
  needs?: Ability;
  /** It runs with Full access, which is asked first. */
  full?: boolean;
}

/** In the order the form lists them. */
export const ABILITIES: Record<Ability, AbilityInfo> = {
  worktrees: { name: "Worktrees", hint: "Create branches in folders of their own" },
  threads: { name: "Threads", hint: "Start agents and send them messages" },
  automations: { name: "Automations", hint: "Create and link them, as drafts" },
  schedule: { name: "Schedule", hint: "Make them ready, to run on their own", needs: "automations" },
  openPullRequests: { name: "Open {pr}s", hint: "Pushes the branch first" },
  mergePullRequests: { name: "Merge {pr}s", hint: "Only those ready to merge" },
  fixConflicts: { name: "Fix conflicts", hint: "Starts a thread with Full access", full: true },
};

export const ABILITY_IDS = Object.keys(ABILITIES) as Ability[];

/** A project as it is added to a bot. */
export const newBotProject = (projectId: string): BotProject => ({
  projectId,
  permission: "edit",
  can: ["worktrees", "threads", "automations"],
});

export function withAbility(can: Ability[], ability: Ability, on: boolean): Ability[] {
  const { needs } = ABILITIES[ability];
  if (on) return ABILITY_IDS.filter((id) => id === ability || id === needs || can.includes(id));
  return can.filter((id) => id !== ability && ABILITIES[id].needs !== ability);
}

const EVENTS: Record<ActivityKind, string> = {
  automationStarted: "Automation started",
  automationCompleted: "Automation completed",
  automationFailed: "Automation failed",
  automationStopped: "Automation stopped",
  automationMissed: "Automation missed",
  automationSkipped: "Automation skipped",
  turnCompleted: "Thread finished",
  turnFailed: "Thread failed",
  turnStopped: "Thread stopped",
  pullRequestOpen: "{Pr} open",
  pullRequestMerged: "{Pr} merged",
  pullRequestClosed: "{Pr} closed",
  checksFailed: "Checks failed",
  checksPassed: "Checks passed",
  conflicts: "Conflicts",
  conflictsSolved: "Conflicts solved",
};

/** The app's own bot, which every other is made and asked through. */
export const ORCHESTRATOR = "orchestrator";

type Nouns = Pick<ForgeWords, "noun" | "title">;

/** A text of these tables, in the words of a project's forge. */
export const forgeText = (text: string, forge: Nouns) => text.replace("{pr}", forge.noun).replace("{Pr}", forge.title);

export const eventText = (kind: ActivityKind, forge: ForgeWords) => forgeText(EVENTS[kind], forge);

/** What is over a message a bot wrote. In its own chat it tells how a thread it started ended. */
export const authorCaption = (botId: string, chatBotId: string | null, name: string) =>
  botId === chatBotId ? "From a thread it started" : `From ${name}`;

/** What a request asks for. `project` and `server` are the names of what it is about. */
export function requestText(access: BotAccess, names: { project: string; server: string; forge: Nouns }): string {
  switch (access.kind) {
    case "project":
      return `Access to ${names.project}`;
    case "ability":
      return `${forgeText(ABILITIES[access.ability].name, names.forge)} in ${names.project}`;
    case "permission":
      return `${permissionName(access.permission)} in ${names.project}`;
    case "server":
      return `${names.server} MCP server`;
  }
}

/** Whether giving it means Full access, which is asked first. */
export const asksFull = (access: BotAccess) =>
  (access.kind === "permission" && access.permission === "full") ||
  (access.kind === "ability" && ABILITIES[access.ability].full === true);

/** A bot without a removed project: neither its policy there nor what was asked about it. */
export const withoutProject = (bot: Bot, projectId: string): Bot => ({
  ...bot,
  projects: bot.projects.filter((p) => p.projectId !== projectId),
  requests: bot.requests.filter((r) => r.access.kind === "server" || r.access.projectId !== projectId),
});

/** A form being typed, with what an answer just added to the bot: saving it must not take that back. */
export function afterAnswer(draft: BotInput, before: BotInput, after: BotInput): BotInput {
  const was = (projectId: string) => before.projects.find((p) => p.projectId === projectId);
  const projects = draft.projects.map((project) => {
    const old = was(project.projectId);
    const now = after.projects.find((p) => p.projectId === project.projectId);
    if (!old || !now) return project;
    return {
      ...project,
      permission: now.permission === old.permission ? project.permission : now.permission,
      can: now.can.filter((a) => !old.can.includes(a)).reduce((can, a) => withAbility(can, a, true), project.can),
    };
  });
  const added = after.projects.filter((p) => !was(p.projectId) && !projects.some((d) => d.projectId === p.projectId));
  const servers = after.servers.filter((s) => !before.servers.includes(s) && !draft.servers.includes(s));
  return { ...draft, projects: [...projects, ...added], servers: [...draft.servers, ...servers] };
}

/** Whether a thread is a chat of a bot's, which shows in the Bots view. The orchestrator's has no project. */
export const isBotChat = (thread: ThreadSummary, bots: Bot[] | null) =>
  thread.projectId === "" || (bots?.some((b) => b.threadId === thread.id) ?? false);

/** The threads of the sidebar's tree. */
export const treeThreads = (threads: ThreadSummary[], bots: Bot[] | null) => threads.filter((t) => !isBotChat(t, bots));
