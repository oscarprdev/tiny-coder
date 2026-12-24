import { isAnswers } from "./questions.ts";
import type { ChecksState, GitOperation, Message, MergeState } from "./types";

/** What the git island offers over the composer. */
export type GitAction =
  | "conflicts"
  | "commit"
  | "pull"
  | "sync"
  | "push"
  | "connect"
  | "create"
  | "checks"
  | "comments"
  | "update"
  | "ready"
  | "merge"
  | "resolve"
  | "view";

/** The open (or draft) pull request of the branch. */
export interface PullState {
  state: "open" | "draft";
  /** What was read of it is about the commit checked out. */
  current: boolean;
  /** Its forge is signed in, which changing it takes. */
  signedIn: boolean;
  /** Its last commit has something the checkout lacks. */
  newer: boolean;
  checks: ChecksState | null;
  unresolved: number;
  /** Unresolved conversations the agent was already sent. */
  addressed: number;
  merge: MergeState | null;
}

export interface GitActionState {
  /** A merge or rebase left halfway through. */
  operation: GitOperation | null;
  /** Null when HEAD is detached. */
  branch: string | null;
  onDefault: boolean;
  /** Everything committed here was merged. */
  merged: boolean;
  /** The branch this one conflicts with. */
  conflictsWith: string | null;
  /** Uncommitted files. */
  changed: number;
  /** Commits that are not pushed. */
  ahead: number;
  /** Commits of origin's copy of the branch that are not pulled. */
  behind: number;
  /** The pushed branch was rewritten. */
  rewritten: boolean;
  /** A pull request can be opened from what was pushed, or could once the forge is connected. */
  create: "connect" | "create" | null;
  /** Null when there is none open, or it is not known yet. */
  pull: PullState | null;
}

/**
 * The next steps of a branch's life, from an edit to the merge. The first is the next one.
 *
 *   merge or rebase halfway -> conflicts, and nothing else
 *   merged                  -> commit, if there is something to
 *   commit -> conflicts -> pull, sync (both sides moved) or push
 *   then, once all of it is on origin and off the default branch:
 *     no pull request -> connect or create
 *     pull request    -> checks, comments, update branch
 *                        draft: ready (signed out: connect or view)
 *                        open:  merge, else view (with why it can't be)
 *                        resolve, once every comment was sent to the agent
 *                        view, to rerun failed checks
 */
export function gitActions(state: GitActionState): GitAction[] {
  const { operation, branch, merged, conflictsWith, changed, ahead, behind, rewritten, pull } = state;
  // Nothing else until it is finished: a commit now would save the conflict markers.
  if (operation) return ["conflicts"];
  if (!branch) return [];
  if (merged) return changed > 0 ? ["commit"] : [];

  const actions: GitAction[] = [];
  if (changed > 0) actions.push("commit");
  if (conflictsWith) actions.push("conflicts");
  // A rewritten branch lacks origin's commits because they were replaced, not because they are new.
  const theirs = !rewritten && (behind > 0 || pull?.newer === true);
  // A push would be refused and a pull can't fast-forward when both moved.
  if (theirs) return [...actions, ahead > 0 ? "sync" : "pull"];
  if (ahead > 0 || rewritten) return [...actions, "push"];
  if (state.onDefault) return actions;
  if (!pull) return state.create ? [...actions, state.create] : actions;
  // What it said is about another commit: it is being read again.
  if (!pull.current) return [...actions, "view"];
  return [...actions, ...pullActions(pull, Boolean(conflictsWith), state.create === "connect")];
}

/** What a pull request still needs, once the branch is on origin as it is here. */
function pullActions(pull: PullState, conflicts: boolean, connect: boolean): GitAction[] {
  const { state, signedIn, checks, unresolved, addressed, merge } = pull;
  const actions: GitAction[] = [];
  const failed = checks === "failed";
  const waiting = unresolved > addressed;
  const behind = merge === "behind" && !conflicts;
  if (failed) actions.push("checks");
  if (waiting) actions.push("comments");
  if (behind) actions.push("update");
  const resolve = unresolved > 0 && !waiting;
  const mergeable = state === "open" && (merge === "ready" || merge === "unstable");
  if (state === "draft") actions.push(signedIn ? "ready" : connect ? "connect" : "view");
  else if (mergeable) {
    // Running checks come first: merging now would not wait for them.
    if (checks === "running") actions.push("view");
    actions.push("merge");
  } else if (!(conflicts || failed || waiting || behind || resolve)) actions.push("view");
  if (resolve) actions.push("resolve");
  if (failed && !actions.includes("view")) actions.push("view");
  return actions;
}

/** What the user asks the agent to do about conflicts. */
export type ConflictFix = { operation: GitOperation } | { branch: string; origin: string; how: "rebase" | "merge" };

// The first line of each request is its own subject: Commit takes it as the message.

/** The message sent for it, in the user's words. */
export function fixConflictsMessage(fix: ConflictFix): string {
  if ("operation" in fix) {
    return `Finish the ${fix.operation} in progress and fix its conflicts\nKeep what both sides meant, and don't push.`;
  }
  const { branch, origin, how } = fix;
  const ask = how === "rebase" ? `Rebase ${branch} onto ${origin}` : `Merge ${origin} into ${branch}`;
  const fetch = origin.startsWith("origin/") ? "Fetch it first, keep" : "Keep";
  return `${ask} and fix the conflicts\n${fetch} what both sides meant, finish the ${how}, and don't push.`;
}

/** Asks to fix the failed checks. `ref` is `#21` or `!21`; `jobs` is empty when they couldn't be read. */
export function fixChecksMessage(ref: string, jobs: { name: string; url: string | null }[]): string {
  const list = jobs.map((job) => `- ${job.name}${job.url ? `: ${job.url}` : ""}`);
  const failed = list.length > 0 ? ["These jobs failed:", ...list] : [];
  return [`Fix the failed checks of ${ref}`, ...failed, "Find out why, fix it, and don't push."].join("\n");
}

/** Sent with the conversations as comments. */
export function addressCommentsMessage(ref: string): string {
  return `Address the review comments of ${ref}\nChange the code where a comment asks for it, say why where you don't, and don't push.`;
}

const SUBJECT_MAX = 72;

/** The commit message: the first line of the thread's last prompt, capitalized and capped. Answers to
 *  the agent's questions are not one: they name no work. */
export function commitMessage(messages: Message[]): string {
  const prompt = [...messages].reverse().find((m) => m.role === "user" && !isAnswers(m.text))?.text ?? "";
  const line = prompt.split("\n").find((l) => l.trim())?.trim() ?? "";
  const subject = [...line].slice(0, SUBJECT_MAX).join("").trim();
  return subject ? subject[0]!.toUpperCase() + subject.slice(1) : "Update";
}
