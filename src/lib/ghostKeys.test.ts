import assert from "node:assert/strict";
import { test } from "node:test";
import { codeOf, DEMO, ROWS } from "./ghostKeys.ts";

const codes = ROWS.flat().map((key) => key.code);

test("every key has its own code", () => {
  assert.equal(new Set(codes).size, codes.length);
});

test("the demo only presses keys of the board, one after the other", () => {
  for (const code of Object.keys(DEMO)) assert.ok(codes.includes(code), code);
  const times = Object.values(DEMO);
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
});

test("a letter is the key that says it, whatever the layout and the case", () => {
  assert.equal(codeOf({ key: "a", code: "KeyA" }), "KeyA");
  assert.equal(codeOf({ key: "A", code: "KeyA" }), "KeyA");
  assert.equal(codeOf({ key: "a", code: "KeyQ" }), "KeyA"); // AZERTY
  assert.equal(codeOf({ key: "s", code: "Semicolon" }), "KeyS"); // Dvorak
  assert.equal(codeOf({ key: ",", code: "KeyM" }), "Comma"); // AZERTY
});

test("what no key says goes by its place", () => {
  assert.equal(codeOf({ key: "ñ", code: "Semicolon" }), "Semicolon");
  assert.equal(codeOf({ key: "{", code: "BracketLeft" }), "BracketLeft");
  assert.equal(codeOf({ key: "å", code: "KeyA" }), "KeyA");
  assert.equal(codeOf({ key: "Dead", code: "KeyE" }), "KeyE");
  assert.equal(codeOf({ key: "Process", code: "KeyK" }), "KeyK");
  assert.equal(codeOf({ key: " ", code: "Space" }), "Space");
});

test("left and right modifiers are two keys", () => {
  assert.equal(codeOf({ key: "Shift", code: "ShiftLeft" }), "ShiftLeft");
  assert.equal(codeOf({ key: "Shift", code: "ShiftRight" }), "ShiftRight");
});

test("both Enter keys are Return", () => {
  assert.equal(codeOf({ key: "Enter", code: "Enter" }), "Enter");
  assert.equal(codeOf({ key: "Enter", code: "NumpadEnter" }), "Enter");
});

test("a key the board does not have is none", () => {
  assert.equal(codeOf({ key: "1", code: "Digit1" }), null);
  assert.equal(codeOf({ key: "Backspace", code: "Backspace" }), null);
  assert.equal(codeOf({ key: "ArrowLeft", code: "ArrowLeft" }), null);
  assert.equal(codeOf({ key: "", code: "" }), null);
});
