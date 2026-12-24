import assert from "node:assert/strict";
import { test } from "node:test";
import { earlierRuns, groupTurns } from "./turns.ts";

const asked = (run: string, continues?: string) => ({ id: `ask-${run}`, role: "user", text: "Go", run, continues }) as never;
const agent = (run: string) =>
  ({ id: `step-${run}`, role: "step", text: "", run, createdAt: 0, step: { id: run, kind: "agent" } }) as never;

test("a run's window shows what it goes on from, the first first", () => {
  const items = groupTurns([asked("a"), agent("a"), asked("x"), agent("x"), asked("b", "a"), agent("b"), asked("c", "b")]);
  const before = (id: string) => earlierRuns(items, id).map((n) => n.step.id);
  assert.deepEqual(before("c"), ["a", "b"]);
  assert.deepEqual(before("a"), []);
  // A failed attempt is not on the way of the one after it.
  const again = groupTurns([asked("a"), agent("a"), asked("b", "a"), agent("b"), asked("c", "a"), agent("c")]);
  assert.deepEqual(earlierRuns(again, "c").map((n) => n.step.id), ["a"]);
  // A circle ends.
  assert.deepEqual(earlierRuns(groupTurns([asked("a", "b"), agent("a"), asked("b", "a"), agent("b")]), "a").length, 1);
});
