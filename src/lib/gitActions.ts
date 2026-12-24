import type { GitOperation, Message } from "./types";

/** What the git island offers over the composer. */
export type GitAction = "conflicts" | "commit" | "push" | "create";

export interface GitActionState {
  /** A merge or rebase left halfway through. */
  operation: GitOperation | null;
  /** Null when HEAD is detached. */
  branch: string | null;
  /** The branch this one conflicts with. */
  conflictsWith: string | null;
  /** Uncommitted files. */
  changed: number;
  /** Commits that are not pushed. */
  ahead: number;
  /** A pull request can be opened from what was pushed. */
  canCreate: boolean;
}

/** What there is to do in a folder, in the order to do it. */
export function gitActions({ operation, branch, conflictsWith, changed, ahead, canCreate }: GitActionState): GitAction[] {
  // Nothing else until it is finished: a commit now would save the conflict markers.
  if (operation) return ["conflicts"];
  if (!branch) return [];
  const actions: GitAction[] = [];
  if (conflictsWith) actions.push("conflicts");
  if (changed > 0) actions.push("commit");
  if (ahead > 0) actions.push("push");
  if (changed === 0 && ahead === 0 && canCreate) actions.push("create");
  return actions;
}

/** What the user asks the agent to do about conflicts. */
export type ConflictFix = { operation: GitOperation } | { branch: string; origin: string; how: "rebase" | "merge" };

/** The message sent for it, in the user's words. */
export function fixConflictsMessage(fix: ConflictFix): string {
  if ("operation" in fix) {
    return `Finish the ${fix.operation} in progress and fix its conflicts. Keep what both sides meant, and don't push.`;
  }
  const { branch, origin, how } = fix;
  const ask = how === "rebase" ? `Rebase ${branch} onto ${origin}` : `Merge ${origin} into ${branch}`;
  const fetch = origin.startsWith("origin/") ? "Fetch it first, keep" : "Keep";
  return `${ask} and fix the conflicts. ${fetch} what both sides meant, finish the ${how}, and don't push.`;
}

const SUBJECT_MAX = 72;

/** The commit message: the first line of the thread's last prompt, capitalized and capped. */
export function commitMessage(messages: Message[]): string {
  const prompt = [...messages].reverse().find((m) => m.role === "user")?.text ?? "";
  const line = prompt.split("\n").find((l) => l.trim())?.trim() ?? "";
  const subject = [...line].slice(0, SUBJECT_MAX).join("").trim();
  return subject ? subject[0]!.toUpperCase() + subject.slice(1) : "Update";
}
