import assert from "node:assert/strict";
import { test } from "node:test";
import { typeHue } from "./agentType.ts";

test("a type keeps its hue, whatever its case", () => {
  assert.equal(typeHue("Explore"), typeHue("Explore"));
  assert.equal(typeHue(" explore "), typeHue("Explore"));
});

test("hues are 30 degrees apart", () => {
  for (const type of ["", "a", "code-reviewer", "vercel:ai-architect"]) {
    const hue = typeHue(type);
    assert.ok(hue >= 0 && hue < 360 && hue % 30 === 0, `${type}: ${hue}`);
  }
});

test("the common types are all different", () => {
  const types = ["general-purpose", "Explore", "Plan", "claude", "statusline-setup", "Parallel"];
  assert.equal(new Set(types.map(typeHue)).size, types.length);
});
