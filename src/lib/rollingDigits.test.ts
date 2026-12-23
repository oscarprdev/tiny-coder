import assert from "node:assert/strict";
import { test } from "node:test";
import { rollDigits } from "./rollingDigits.ts";

test("a growing digit rolls forward to its target, keyed by place from the right", () => {
  assert.deepEqual(rollDigits(12, 15), [
    { place: 1, strip: ["1"], start: 0, end: 0, width: "same" },
    { place: 0, strip: ["2", "3", "4", "5"], start: 0, end: 3, width: "same" },
  ]);
});

test("a growing number wraps past nine instead of going back", () => {
  assert.deepEqual(rollDigits(8, 11), [
    { place: 1, strip: ["", "1"], start: 0, end: 1, width: "grows" },
    { place: 0, strip: ["8", "9", "0", "1"], start: 0, end: 3, width: "same" },
  ]);
});

test("99 to 100 adds a place on the left", () => {
  assert.deepEqual(rollDigits(99, 100), [
    { place: 2, strip: ["", "1"], start: 0, end: 1, width: "grows" },
    { place: 1, strip: ["9", "0"], start: 0, end: 1, width: "same" },
    { place: 0, strip: ["9", "0"], start: 0, end: 1, width: "same" },
  ]);
});

test("100 to 99 rolls the other way and drops the place", () => {
  // The strip reads downwards from the target, so it moves back to it.
  assert.deepEqual(rollDigits(100, 99), [
    { place: 2, strip: ["", "1"], start: 1, end: 0, width: "shrinks" },
    { place: 1, strip: ["9", "0"], start: 1, end: 0, width: "same" },
    { place: 0, strip: ["9", "0"], start: 1, end: 0, width: "same" },
  ]);
});

test("a shrinking number wraps past zero", () => {
  assert.deepEqual(rollDigits(21, 19), [
    { place: 1, strip: ["1", "2"], start: 1, end: 0, width: "same" },
    { place: 0, strip: ["9", "0", "1"], start: 2, end: 0, width: "same" },
  ]);
});
