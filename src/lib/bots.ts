// What a bot can be allowed, and the words for what happens in its projects.
import type { ForgeWords } from "./forge";
import type { Ability, ActivityKind, BotProject } from "./types";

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
  if (on) return ABILITY_IDS.filter((id) => id === ability || can.includes(id));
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

/** A text of these tables, in the words of a project's forge. */
export const forgeText = (text: string, forge: ForgeWords) => text.replace("{pr}", forge.noun).replace("{Pr}", forge.title);

export const eventText = (kind: ActivityKind, forge: ForgeWords) => forgeText(EVENTS[kind], forge);
