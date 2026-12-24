import assert from "node:assert/strict";
import { test } from "node:test";
import { byFinish, byStatus, islandTally, tallyParts } from "./agentTally.ts";

const agent = (output: string | null, isError = false, startedAt = 0, durationMs: number | null = null) => ({
  startedAt,
  step: { output, isError, durationMs },
});
const done = agent("ok");
const failed = agent("boom", true);
const running = agent(null);
const text = (agents: ReturnType<typeof agent>[]) => tallyParts(agents).join("");
const island = (agents: ReturnType<typeof agent>[]) => {
  const { label, detail } = islandTally(agents);
  return [label, detail.join("")];
};

test("says how many failed", () => {
  assert.equal(text([done, failed, done]), "2 of 3 · 1 failed");
});

test("says how many were cut off", () => {
  assert.equal(text([done, running, running]), "1 of 3 · 2 not finished");
  assert.equal(text([failed, running]), "0 of 2 · 1 failed · 1 not finished");
});

test("says when every one is done", () => {
  assert.equal(text([done, done]), "2 of 2");
});

test("the counts are numbers of their own, to roll", () => {
  assert.deepEqual(tallyParts([done, running]), [1, " of ", 2, " · ", 1, " not finished"]);
  assert.deepEqual(islandTally([done, running]).detail, [1, "/", 2]);
});

test("the island counts those at work of all", () => {
  assert.deepEqual(island([done, running, done, done]), ["Sub-agents working", "1/4"]);
  assert.deepEqual(island([running]), ["Sub-agent working", "1/1"]);
  assert.equal(islandTally([done, running]).title, "Sub-agents");
});

test("the island says when none is at work", () => {
  assert.deepEqual(island([done, done]), ["Sub-agents completed", "2/2"]);
  assert.deepEqual(island([done]), ["Sub-agent completed", "1/1"]);
});

test("the island says how many failed", () => {
  assert.deepEqual(island([failed, running]), ["Sub-agents working", "1/2 · 1 failed"]);
  assert.deepEqual(island([failed, done]), ["Sub-agents completed", "2/2 · 1 failed"]);
  assert.equal(islandTally([failed, done]).failed, 1);
});

test("the last to finish comes first", () => {
  const early = agent("ok", false, 0, 10);
  const late = agent("ok", false, 5, 100);
  const cut = agent(null, false, 50);
  assert.deepEqual(byFinish([early, late, cut]), [late, cut, early]);
});

test("those at work come first, in the order they were launched", () => {
  const first = agent(null, false, 1);
  const early = agent("ok", false, 2, 10);
  const second = agent(null, false, 3);
  const late = agent("ok", false, 4, 100);
  assert.deepEqual(byStatus([first, early, second, late]), [first, second, late, early]);
});
