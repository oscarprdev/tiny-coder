import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_PLACES, rewritePlaces, step, visit } from "./places.ts";

const a = { path: "a.ts", line: 1 };
const b = { path: "b.ts", line: 5 };

test("visit keeps the line left behind", () => {
  const places = visit(visit(NO_PLACES, null, a), { path: "a.ts", line: 9 }, b);
  assert.deepEqual(places.list, [{ path: "a.ts", line: 9 }, b]);
  assert.equal(places.index, 1);
});

test("step back and forward", () => {
  const places = visit(visit(NO_PLACES, null, a), a, b);
  const back = step(places, -1, "b.ts", 7)!;
  assert.equal(back.index, 0);
  assert.equal(back.list[1]!.line, 7);
  assert.equal(step(back, -1, "a.ts", 1), null);
  assert.equal(step(back, 1, "a.ts", 1)!.index, 1);
});

test("removed files leave no place", () => {
  const places = visit(visit(NO_PLACES, null, a), a, b);
  const left = rewritePlaces(places, (path) => (path === "b.ts" ? null : path));
  assert.deepEqual(left, { list: [a], index: 0 });
});
