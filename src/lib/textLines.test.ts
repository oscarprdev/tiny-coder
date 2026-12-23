import assert from "node:assert/strict";
import { test } from "node:test";
import { scrolled, textLines, type TextRect } from "./textLines.ts";

const rect = (x1: number, x2: number, y1: number, height = 16, lineHeight = 20): TextRect => ({
  x1,
  x2,
  y1,
  y2: y1 + height,
  lineHeight,
  clipTop: -Infinity,
  clipBottom: Infinity,
});
const lines = (rects: TextRect[], previous: ReturnType<typeof textLines> = [], from = 0) => {
  let key = from;
  return textLines(rects, previous, () => key++);
};

test("nothing selected has no lines", () => {
  assert.deepEqual(lines([]), []);
});

test("a rect grows to its line height around its centre", () => {
  assert.deepEqual(lines([rect(10, 50, 2)]), [{ key: 0, x1: 10, x2: 50, y1: 0, y2: 20 }]);
});

test("rects on one visual line are one box, whatever their order", () => {
  const found = lines([rect(80, 120, 2), rect(10, 40, 2), rect(40, 80, 3, 14, 18)]);
  assert.deepEqual(found, [{ key: 0, x1: 10, x2: 120, y1: 0, y2: 20 }]);
});

test("lines are ordered top to bottom, and close ones meet halfway", () => {
  const found = lines([rect(0, 30, 26), rect(0, 100, 2)]);
  assert.deepEqual(found.map((l) => [l.y1, l.y2]), [[0, 22], [22, 44]]);
});

test("overlapping lines meet halfway too", () => {
  const found = lines([rect(0, 100, 2), rect(0, 100, 16)]);
  assert.deepEqual(found.map((l) => [l.y1, l.y2]), [[0, 17], [17, 34]]);
});

test("lines 6px or more apart stay apart", () => {
  const found = lines([rect(0, 100, 2), rect(0, 100, 28)]);
  assert.deepEqual(found.map((l) => [l.y1, l.y2]), [[0, 20], [26, 46]]);
});

test("a narrow line becomes a stub", () => {
  assert.deepEqual(lines([rect(10, 10, 2)]), [{ key: 0, x1: 10, x2: 16, y1: 0, y2: 20 }]);
});

test("a line cut by its block is grown where it is, then cut", () => {
  const top = { ...rect(0, 100, -6), clipTop: 0, clipBottom: 100 };
  const bottom = { ...rect(0, 100, 90), clipTop: 0, clipBottom: 100 };
  assert.deepEqual(lines([top, bottom]).map((l) => [l.y1, l.y2]), [[0, 12], [88, 100]]);
});

test("a line keeps the key of the one drawn before at its height", () => {
  const before = lines([rect(0, 100, 2), rect(0, 100, 42)]);
  const after = lines([rect(0, 300, 42), rect(0, 50, 82)], before, 10);
  assert.deepEqual(after.map((l) => l.key), [1, 10]);
});

test("one earlier line gives its key once", () => {
  const before = [{ key: 7, x1: 0, x2: 10, y1: 0, y2: 100 }];
  assert.deepEqual(lines([rect(0, 10, 2), rect(0, 10, 42)], before, 20).map((l) => l.key), [7, 20]);
});

test("rects measured in a scrolled box move into its content, cuts included", () => {
  const cut = { ...rect(10, 50, 2), clipTop: 0, clipBottom: 100 };
  assert.deepEqual(scrolled([cut], 40), [{ ...cut, y1: 42, y2: 58, clipTop: 40, clipBottom: 140 }]);
});

test("a rect with no cut stays uncut once moved", () => {
  const [moved] = scrolled([rect(10, 50, 2)], 40);
  assert.deepEqual([moved?.clipTop, moved?.clipBottom], [-Infinity, Infinity]);
});
