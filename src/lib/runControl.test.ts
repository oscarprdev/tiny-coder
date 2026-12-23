import assert from "node:assert/strict";
import { test } from "node:test";
import { runState } from "./runControl.ts";

const run = (paused = false, stopping = false) => ({ paused, stopping });

test("only a parallel run can be stopped or paused", () => {
  // The provider's own sub-agents have no run of their own.
  assert.equal(runState(undefined, null), null);
  assert.equal(runState(run(), null), "running");
  assert.equal(runState(run(), undefined), "running");
});

test("a paused run says so until it is stopped", () => {
  assert.equal(runState(run(true), null), "paused");
  assert.equal(runState(run(true, true), null), "stopping");
  assert.equal(runState(run(false, true), null), "stopping");
});

test("a sub-agent that is over offers nothing", () => {
  assert.equal(runState(run(true), "Done."), null);
  assert.equal(runState(run(), ""), null);
});
