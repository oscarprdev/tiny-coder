import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chipBeside,
  chipsIn,
  removeChip,
  sameSegments,
  segmentText,
  segmentsText,
  typingAfterEdit,
  type Chip,
  type Segment,
} from "./composerText.ts";

const known = { "/": new Set(["tauri", "tauri-patterns", "vercel", "vercel:deploy"]), "@": new Set<string>() };
const text = (value: string): Segment => ({ kind: "text", text: value });
const chip = (name: string, start: number): Chip => ({ kind: "chip", mark: "/", name, start, end: start + name.length + 1 });
const names = (segments: Segment[]) => segments.flatMap((s) => (s.kind === "chip" ? [s.name] : []));

test("a finished token is a chip at its place in the sentence", () => {
  assert.deepEqual(segmentText("use /tauri now", known, null), [text("use "), chip("tauri", 4), text(" now")]);
});

test("a restored or pasted token at the end is a chip", () => {
  assert.deepEqual(segmentText("/tauri", known, null), [chip("tauri", 0)]);
});

test("unknown names and paths stay text", () => {
  assert.deepEqual(segmentText("/nope src/tauri", known, null), [text("/nope src/tauri")]);
});

test("an empty value has no segments", () => {
  assert.deepEqual(segmentText("", known, null), []);
});

test("punctuation after a token stays text", () => {
  assert.deepEqual(segmentText("/tauri.", known, 7), [chip("tauri", 0), text(".")]);
});

test("the token being typed at its end is not a chip yet", () => {
  assert.deepEqual(segmentText("/tauri", known, 6), [text("/tauri")]);
});

test("typing a token before existing text keeps it open", () => {
  assert.deepEqual(names(segmentText("/tauri now", known, 6)), []);
});

test("a caret inside a token keeps it open", () => {
  assert.deepEqual(names(segmentText("/tauri", known, 1)), []);
});

test("typing elsewhere does not open a finished token", () => {
  assert.deepEqual(names(segmentText("/tauri and more", known, 15)), ["tauri"]);
  assert.deepEqual(names(segmentText("a /tauri", known, 1)), ["tauri"]);
});

test("punctuation that may continue a longer name keeps the token open", () => {
  assert.deepEqual(names(segmentText("/vercel:", known, 8)), []);
});

test("every occurrence of a skill is its own chip", () => {
  assert.deepEqual(names(segmentText("/tauri /tauri ", known, null)), ["tauri", "tauri"]);
});

test("segments read back as the string they came from", () => {
  const value = "a /tauri, then /vercel:deploy\n/tauri";
  assert.equal(segmentsText(segmentText(value, known, null)), value);
});

test("segments compare by kind, text and name", () => {
  assert.equal(sameSegments([text("a "), chip("tauri", 2)], [text("a "), chip("tauri", 2)]), true);
  assert.equal(sameSegments([text("a /tauri")], [text("a "), chip("tauri", 2)]), false);
  assert.equal(sameSegments([chip("tauri", 0)], [chip("vercel", 0)]), false);
  assert.equal(sameSegments([text("a")], [text("b")]), false);
});

test("typed text leaves the token at the caret open", () => {
  assert.equal(typingAfterEdit("/taur", [text("/taur")], "/tauri", 6, true), 6);
});

test("pasted text leaves nothing open", () => {
  assert.equal(typingAfterEdit("", [], "/tauri", 6, false), null);
});

test("deleting the space after a chip keeps it a chip", () => {
  const before = segmentText("/tauri ", known, null);
  assert.equal(typingAfterEdit("/tauri ", before, "/tauri", 6, true), null);
});

test("typing more right after a chip reopens it", () => {
  const before = segmentText("/tauri", known, null);
  assert.equal(typingAfterEdit("/tauri", before, "/tauri-", 7, true), 7);
});

test("removing a chip takes the space it leaves behind", () => {
  assert.deepEqual(removeChip("a /tauri b", chip("tauri", 2)), { text: "a b", caret: 2 });
  assert.deepEqual(removeChip("a /tauri", chip("tauri", 2)), { text: "a", caret: 1 });
  assert.deepEqual(removeChip("/tauri ", chip("tauri", 0)), { text: "", caret: 0 });
});

test("removing a chip leaves the other chips of that skill", () => {
  assert.deepEqual(removeChip("/tauri x /tauri", chip("tauri", 9)), { text: "/tauri x", caret: 8 });
});

test("finds the chip the caret touches in a direction", () => {
  const segments = segmentText("a /tauri b", known, null);
  assert.deepEqual(chipBeside(segments, 8, "back"), chip("tauri", 2));
  assert.deepEqual(chipBeside(segments, 2, "forward"), chip("tauri", 2));
  assert.equal(chipBeside(segments, 8, "forward"), null);
  assert.equal(chipBeside(segments, 2, "back"), null);
});

test("a selection takes the chips it covers, by their order", () => {
  const segments = segmentText("/tauri and /vercel now", known, null);
  assert.deepEqual(chipsIn(segments, 0, 22), [0, 1]);
  assert.deepEqual(chipsIn(segments, 6, 12), [1]);
});

test("a selection that only touches a chip does not take it", () => {
  const segments = segmentText("a /tauri b", known, null);
  assert.deepEqual(chipsIn(segments, 0, 2), []);
  assert.deepEqual(chipsIn(segments, 8, 10), []);
  assert.deepEqual(chipsIn(segments, 4, 4), []);
});
