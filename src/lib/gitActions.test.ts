import assert from "node:assert/strict";
import { test } from "node:test";
import { fixConflictsMessage, gitActions, type GitActionState } from "./gitActions.ts";

const clean: GitActionState = {
  operation: null,
  branch: "feat/x",
  conflictsWith: null,
  changed: 0,
  ahead: 0,
  canCreate: true,
};

test("offers what is left to do, and a pull request only once nothing is", () => {
  assert.deepEqual(gitActions({ ...clean, conflictsWith: "origin/main", changed: 2, ahead: 1 }), [
    "conflicts",
    "commit",
    "push",
  ]);
  assert.deepEqual(gitActions({ ...clean, ahead: 1 }), ["push"]);
  assert.deepEqual(gitActions(clean), ["create"]);
  assert.deepEqual(gitActions({ ...clean, branch: null, changed: 2 }), []);
});

test("an unfinished rebase offers only to fix it, never a commit", () => {
  assert.deepEqual(gitActions({ ...clean, operation: "rebase", branch: null, changed: 3 }), ["conflicts"]);
});

test("the request says which way to go, fetching only a remote branch", () => {
  const rebase = fixConflictsMessage({ branch: "feat/x", origin: "origin/main", how: "rebase" });
  assert.match(rebase, /^Rebase feat\/x onto origin\/main .*Fetch it first.*don't push\.$/);
  const merge = fixConflictsMessage({ branch: "feat/x", origin: "main", how: "merge" });
  assert.match(merge, /^Merge main into feat\/x /);
  assert.doesNotMatch(merge, /Fetch/i);
  assert.match(fixConflictsMessage({ operation: "merge" }), /^Finish the merge in progress/);
});
