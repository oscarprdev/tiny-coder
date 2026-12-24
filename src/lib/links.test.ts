import { test } from "node:test";
import assert from "node:assert/strict";
import { timeAgo } from "./links.ts";

const now = Date.parse("2026-03-10T12:00:00Z");

test("how long ago is told of a date as written or as milliseconds", () => {
  assert.equal(timeAgo("2026-03-10T10:00:00Z", now), "2h ago");
  assert.equal(timeAgo(now - 2 * 3_600_000, now), "2h ago");
  assert.equal(timeAgo(now - 3 * 86_400_000, now), "3d ago");
  // What started after the last tick of the clock.
  assert.equal(timeAgo(now + 5_000, now), "just now");
  assert.equal(timeAgo("never", now), "");
});
