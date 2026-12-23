import { test } from "node:test";
import assert from "node:assert/strict";
import { floatingBox } from "./floatingBox.ts";

const composer = (top: number, bottom: number) => ({ top, bottom, left: 40, width: 600 });

test("it goes under the composer while there is room there", () => {
  assert.deepEqual(floatingBox(composer(500, 600), 900), { left: 40, width: 600, maxHeight: 286, top: 606, bottom: null });
});

test("without enough room under it, it takes the side with more", () => {
  assert.deepEqual(floatingBox(composer(500, 640), 800), { left: 40, width: 600, maxHeight: 486, top: null, bottom: 306 });
  assert.equal(floatingBox(composer(100, 240), 500).top, 246);
});

test("it never gets too short to use", () => {
  assert.equal(floatingBox(composer(60, 200), 260).maxHeight, 120);
});
