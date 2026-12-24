import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addressCommentsMessage,
  commitMessage,
  fixChecksMessage,
  fixConflictsMessage,
  gitActions,
  type GitAction,
  type GitActionState,
  type PullState,
} from "./gitActions.ts";

const clean: GitActionState = {
  operation: null,
  branch: "feat/x",
  onDefault: false,
  merged: false,
  conflictsWith: null,
  changed: 0,
  ahead: 0,
  behind: 0,
  rewritten: false,
  create: null,
  pull: null,
};

const open: PullState = {
  state: "open",
  current: true,
  signedIn: true,
  newer: false,
  checks: "passed",
  unresolved: 0,
  addressed: 0,
  merge: "ready",
};

const withPull = (pull: Partial<PullState>, state: Partial<GitActionState> = {}): Partial<GitActionState> => ({
  ...state,
  pull: { ...open, ...pull },
});
const draft = (pull: Partial<PullState> = {}) => withPull({ state: "draft", merge: null, ...pull });

const FLOW: [string, Partial<GitActionState>, GitAction[]][] = [
  ["a clean branch without anything to open", {}, []],
  ["a detached HEAD", { branch: null, changed: 2 }, []],
  ["an unfinished rebase, never a commit", { operation: "rebase", branch: null, changed: 3 }, ["conflicts"]],
  ["uncommitted files", { changed: 2 }, ["commit"]],
  ["dirty with a ready pull request", withPull({}, { changed: 1 }), ["commit", "merge"]],
  ["conflicts with the base", { conflictsWith: "origin/main", changed: 2, ahead: 1 }, ["commit", "conflicts", "push"]],
  ["behind origin", { behind: 2 }, ["pull"]],
  ["someone else pushed, not fetched yet", withPull({ newer: true, current: false }), ["pull"]],
  ["both sides moved", { behind: 1, ahead: 1 }, ["sync"]],
  ["both moved, told by the forge", withPull({ newer: true, current: false }, { ahead: 1 }), ["sync"]],
  ["unpushed commits", withPull({ current: false }, { ahead: 1 }), ["push"]],
  ["a rewritten branch", { rewritten: true, ahead: 1, behind: 1 }, ["push"]],
  ["a branch reset behind what was pushed", { rewritten: true, behind: 1 }, ["push"]],
  ["pushed without a pull request", { create: "create" }, ["create"]],
  ["pushed without a sign-in", { create: "connect" }, ["connect"]],
  ["dirty and pushed", { create: "create", changed: 1 }, ["commit", "create"]],
  ["a draft", draft(), ["ready"]],
  ["a draft with failed checks", draft({ checks: "failed" }), ["checks", "ready", "view"]],
  ["a signed-out draft", { ...draft({ signedIn: false }), create: "connect" }, ["connect"]],
  ["a signed-out draft, the sign-in not known", draft({ signedIn: false }), ["view"]],
  ["a signed-out draft with failed checks", draft({ signedIn: false, checks: "failed" }), ["checks", "view"]],
  [
    "a signed-out draft with failed checks to connect",
    { ...draft({ signedIn: false, checks: "failed" }), create: "connect" },
    ["checks", "connect", "view"],
  ],
  ["a ready one", withPull({}), ["merge"]],
  ["running checks", withPull({ checks: "running", merge: "unstable" }), ["view", "merge"]],
  ["failed checks that are not required", withPull({ checks: "failed", merge: "unstable" }), ["checks", "merge", "view"]],
  ["failed checks that block", withPull({ checks: "failed", merge: "blocked" }), ["checks", "view"]],
  ["behind its base", withPull({ merge: "behind" }), ["update"]],
  ["behind a base it conflicts with", withPull({ merge: "behind" }, { conflictsWith: "origin/main" }), ["conflicts"]],
  ["conflicting, as the forge says", withPull({ merge: "conflicts" }, { conflictsWith: "origin/main" }), ["conflicts"]],
  ["blocked", withPull({ merge: "blocked" }), ["view"]],
  ["blocked while checks run", withPull({ merge: "blocked", checks: "running" }), ["view"]],
  ["still being checked", withPull({ merge: "checking" }), ["view"]],
  ["unreadable merge state", withPull({ merge: null }), ["view"]],
  ["read about another commit", withPull({ current: false, checks: "failed" }), ["view"]],
  ["new comments", withPull({ unresolved: 3 }), ["comments", "merge"]],
  ["new comments on a blocked one", withPull({ unresolved: 3, merge: "blocked" }), ["comments"]],
  ["some addressed, some new", withPull({ unresolved: 3, addressed: 2 }), ["comments", "merge"]],
  ["all addressed", withPull({ unresolved: 3, addressed: 3 }), ["merge", "resolve"]],
  ["all addressed, not mergeable", withPull({ unresolved: 1, addressed: 1, merge: "blocked" }), ["resolve"]],
  ["all addressed on a draft", draft({ unresolved: 1, addressed: 1 }), ["ready", "resolve"]],
  ["merged", withPull({}, { merged: true, ahead: 1, conflictsWith: "origin/main" }), []],
  ["merged with new edits", { merged: true, changed: 1, ahead: 1 }, ["commit"]],
  ["the default branch", { onDefault: true, create: "create" }, []],
  ["the default branch, unpushed", { onDefault: true, ahead: 1 }, ["push"]],
];

test("the next step comes first, then the others possible now", () => {
  for (const [name, state, expected] of FLOW) {
    assert.deepEqual(gitActions({ ...clean, ...state }), expected, name);
  }
});

const subject = (text: string) => commitMessage([{ role: "user", text } as never]);

test("each request starts with a subject a commit can take", () => {
  const jobs = [{ name: "test", url: "https://ci/1" }, { name: "lint", url: null }];
  const requests: [string, string][] = [
    [fixConflictsMessage({ operation: "merge" }), "Finish the merge in progress and fix its conflicts"],
    [
      fixConflictsMessage({ branch: "feat/x", origin: "origin/main", how: "rebase" }),
      "Rebase feat/x onto origin/main and fix the conflicts",
    ],
    [fixConflictsMessage({ branch: "feat/x", origin: "main", how: "merge" }), "Merge main into feat/x and fix the conflicts"],
    [fixChecksMessage("#21", jobs), "Fix the failed checks of #21"],
    [addressCommentsMessage("!3"), "Address the review comments of !3"],
  ];
  for (const [message, first] of requests) {
    assert.equal(subject(message), first);
    assert.match(message, /don't push\.$/);
  }
});

test("an answer to the agent's questions is no subject", () => {
  const thread = [
    { role: "user", text: "Add a login page" },
    { role: "user", text: "Which provider?\n→ GitHub" },
  ];
  assert.equal(commitMessage(thread as never), "Add a login page");
});

test("the requests say what is at hand", () => {
  const remote = fixConflictsMessage({ branch: "feat/x", origin: "origin/main", how: "rebase" });
  assert.match(remote, /Fetch it first/);
  assert.doesNotMatch(fixConflictsMessage({ branch: "feat/x", origin: "main", how: "merge" }), /Fetch/i);
  const checks = fixChecksMessage("#21", [{ name: "test", url: "https://ci/1" }, { name: "lint", url: null }]);
  assert.match(checks, /\n- test: https:\/\/ci\/1\n- lint\n/);
  assert.doesNotMatch(fixChecksMessage("#21", []), /jobs failed/);
});
