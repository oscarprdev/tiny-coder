import { test } from "node:test";
import assert from "node:assert/strict";
import { runToOpen } from "./runThread.ts";
import type { AutomationRun, RunStatus } from "./types";

const run = (id: string, status: RunStatus, threadId: string | null = id) =>
  ({ id, status, threadId }) as AutomationRun;

const open = (runs: AutomationRun[], threads: string[]) => runToOpen(runs, (id) => threads.includes(id))?.id ?? null;

test("the running run's thread comes first", () => {
  assert.equal(open([run("b", "running"), run("a", "completed")], ["a", "b"]), "b");
});

test("with several folders, one still going comes before one that ended", () => {
  assert.equal(open([run("b", "completed"), run("a", "running")], ["a", "b"]), "a");
});

test("a running run without its thread leaves the one before", () => {
  assert.equal(open([run("b", "running", null), run("a", "failed")], ["a"]), "a");
});

test("runs that never ran, and deleted threads, are passed over", () => {
  const runs = [run("d", "skipped"), run("c", "missed"), run("b", "completed"), run("a", "stopped")];
  assert.equal(open(runs, ["a", "c", "d"]), "a");
  assert.equal(open(runs, []), null);
});
