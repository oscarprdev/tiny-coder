import { test } from "node:test";
import assert from "node:assert/strict";
import { newBotProject, withAbility } from "./bots.ts";

test("turning automations off takes schedule with it", () => {
  assert.deepEqual(withAbility(["threads", "automations", "schedule"], "automations", false), ["threads"]);
});

test("abilities stay in the order the form lists them", () => {
  assert.deepEqual(withAbility(["threads", "fixConflicts"], "worktrees", true), ["worktrees", "threads", "fixConflicts"]);
});

test("a project added to a bot allows no merging, scheduling nor fixing conflicts", () => {
  const { can } = newBotProject("p");
  for (const ability of ["mergePullRequests", "schedule", "fixConflicts"] as const) {
    assert.ok(!can.includes(ability), ability);
  }
});
