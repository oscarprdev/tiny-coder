import assert from "node:assert/strict";
import { test } from "node:test";
import { byFinish, tallyParts } from "./agentTally.ts";

const agent = (output: string | null, isError = false, startedAt = 0, durationMs: number | null = null) => ({
  startedAt,
  step: { output, isError, durationMs },
});
const done = agent("ok");
const failed = agent("boom", true);
const running = agent(null);
const text = (agents: ReturnType<typeof agent>[], live: boolean) => tallyParts(agents, live).join("");

test("counts the successes of all", () => {
  assert.equal(text([done, done, running, running, running], true), "2 of 5 done");
});

test("says how many failed", () => {
  assert.equal(text([done, failed, running], true), "1 of 3 done · 1 failed");
});

test("says how many were cut off once the turn is over", () => {
  assert.equal(text([done, running, running], false), "1 of 3 done · 2 not finished");
  assert.equal(text([failed, running], false), "0 of 2 done · 1 failed · 1 not finished");
});

test("says when every one is done", () => {
  assert.equal(text([done, done], false), "All 2 done");
});

test("the counts are numbers of their own, to roll", () => {
  assert.deepEqual(tallyParts([done, running], true), [1, " of ", 2, " done"]);
});

test("the last to finish comes first", () => {
  const early = agent("ok", false, 0, 10);
  const late = agent("ok", false, 5, 100);
  const cut = agent(null, false, 50);
  assert.deepEqual(byFinish([early, late, cut]), [late, cut, early]);
});
