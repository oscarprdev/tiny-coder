import assert from "node:assert/strict";
import { test } from "node:test";
import { easeLines, easeSpan, lineAt, lineStarts, selectedSpans, shapePath, type LineBox } from "./selectionShape.ts";

const line = (key: number, x1: number, x2: number): LineBox => ({ key, x1, x2, y1: key * 20, y2: key * 20 + 20 });
const count = (path: string, command: string) => path.split(command).length - 1;

test("nothing selected draws nothing", () => {
  assert.equal(shapePath([], 6), "");
  assert.equal(shapePath([line(0, 10, 10)], 6), "");
});

test("one line is a rectangle with four round corners", () => {
  assert.equal(shapePath([line(0, 0, 100)], 6), "M6 0L94 0Q100 0 100 6L100 14Q100 20 94 20L6 20Q0 20 0 14L0 6Q0 0 6 0Z");
});

test("stacked lines of one width make one rectangle", () => {
  const path = shapePath([line(0, 0, 100), line(1, 0, 100)], 6);
  assert.equal(count(path, "M"), 1);
  assert.equal(count(path, "Q"), 4);
});

test("lines of different widths make one continuous outline", () => {
  const path = shapePath([line(0, 40, 200), line(1, 0, 200), line(2, 0, 90)], 6);
  assert.equal(count(path, "M"), 1);
  assert.equal(count(path, "Q"), 8);
});

test("edges that almost meet are joined, leaving no tiny step", () => {
  const path = shapePath([line(0, 0, 100), line(1, 0, 104), line(2, 0, 108)], 6);
  assert.equal(count(path, "Q"), 4);
  assert.ok(path.includes("108"));
  assert.ok(!path.includes("104"));
});

test("lines that do not touch are separate shapes", () => {
  assert.equal(count(shapePath([line(0, 80, 120), line(1, 0, 30)], 6), "M"), 2);
  assert.equal(count(shapePath([line(0, 0, 100), line(3, 0, 100)], 6), "M"), 2);
});

test("corners shrink to fit a narrow line", () => {
  assert.ok(shapePath([line(0, 0, 4)], 6).startsWith("M2 0"));
});

test("a new line grows from its left edge and settles on its target", () => {
  const first = easeLines([], [line(0, 10, 110)], 0.5);
  assert.deepEqual(first.lines, [line(0, 10, 60)]);
  assert.equal(first.settled, false);
  assert.deepEqual(easeLines([line(0, 10, 109.8)], [line(0, 10, 110)], 0.5), { lines: [line(0, 10, 110)], settled: true });
});

test("lines no longer selected are dropped at once", () => {
  assert.deepEqual(easeLines([line(0, 0, 50), line(1, 0, 50)], [line(0, 0, 50)], 0.5).lines, [line(0, 0, 50)]);
});

test("the bar grows down from its top", () => {
  assert.deepEqual(easeSpan(null, { y1: 20, y2: 60 }, 0.5), { span: { y1: 20, y2: 40 }, settled: false });
  assert.deepEqual(easeSpan({ y1: 20, y2: 59.8 }, { y1: 20, y2: 60 }, 0.5), { span: { y1: 20, y2: 60 }, settled: true });
});

test("finds the line of an offset", () => {
  const starts = lineStarts("ab\n\ncd");
  assert.deepEqual(starts, [0, 3, 4]);
  assert.equal(lineAt(starts, 0), 0);
  assert.equal(lineAt(starts, 2), 0);
  assert.equal(lineAt(starts, 3), 1);
  assert.equal(lineAt(starts, 6), 2);
});

test("splits a selection into its lines", () => {
  const value = "hello\n\nworld";
  assert.deepEqual(selectedSpans(lineStarts(value), value.length, 2, 10, 0, 99), {
    startLine: 0,
    endLine: 2,
    spans: [
      { line: 0, lineStart: 0, from: 2, to: 5, newline: true },
      { line: 1, lineStart: 6, from: 6, to: 6, newline: true },
      { line: 2, lineStart: 7, from: 7, to: 10, newline: false },
    ],
  });
});

test("a selection ending at the start of a line leaves that line out", () => {
  const value = "one\ntwo";
  const found = selectedSpans(lineStarts(value), value.length, 0, 4, 0, 99);
  assert.equal(found?.endLine, 0);
  assert.deepEqual(found?.spans, [{ line: 0, lineStart: 0, from: 0, to: 3, newline: true }]);
});

test("only the lines in view are listed, the range stays whole", () => {
  const value = "a\nb\nc\nd\ne";
  const found = selectedSpans(lineStarts(value), value.length, 0, value.length, 2, 3);
  assert.equal(found?.startLine, 0);
  assert.equal(found?.endLine, 4);
  assert.deepEqual(found?.spans.map((s) => s.line), [2, 3]);
});

test("a caret is not a selection", () => {
  assert.equal(selectedSpans([0], 3, 1, 1, 0, 99), null);
});
