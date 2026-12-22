import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "./once.ts";

test("runs on the first call only", () => {
  let runs = 0;
  const run = once(() => runs++);
  assert.equal(runs, 0);
  run();
  run();
  assert.equal(runs, 1);
});
