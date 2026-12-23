import assert from "node:assert/strict";
import { test } from "node:test";
import { isFeatureOn, readOverrides, setFeature } from "./features.ts";

test("a flag starts as its default", () => {
  assert.equal(isFeatureOn("copyOnSelect", {}), true);
});

test("only what differs from the default is kept", () => {
  const off = setFeature({}, "copyOnSelect", false);
  assert.deepEqual(off, { copyOnSelect: false });
  assert.equal(isFeatureOn("copyOnSelect", off), false);
  assert.deepEqual(setFeature(off, "copyOnSelect", true), {});
});

test("bad or unknown stored data is left out", () => {
  for (const stored of [undefined, null, "no", 3, { copyOnSelect: "false" }, { gone: true }]) {
    assert.deepEqual(readOverrides(stored), {});
  }
  assert.deepEqual(readOverrides({ copyOnSelect: false, gone: true }), { copyOnSelect: false });
});
