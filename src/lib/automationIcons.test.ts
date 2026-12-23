import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTOMATION_ICONS, DEFAULT_ICON, ICON_COLUMNS, iconOf, moveInGrid } from "./automationIcons.ts";

test("an icon this build doesn't have is the default one", () => {
  assert.equal(iconOf("bug"), "bug");
  assert.equal(iconOf("fromALaterBuild"), DEFAULT_ICON);
  assert.equal(iconOf(""), DEFAULT_ICON);
});

test("the ids are what Rust keeps, and fill the picker's rows", () => {
  assert.equal(new Set(AUTOMATION_ICONS).size, AUTOMATION_ICONS.length);
  for (const id of AUTOMATION_ICONS) assert.match(id, /^[a-zA-Z]{1,32}$/);
  assert.equal(AUTOMATION_ICONS.length % ICON_COLUMNS, 0);
});

test("the arrows move in the grid and stop at its ends", () => {
  assert.equal(moveInGrid("ArrowRight", 0), 1);
  assert.equal(moveInGrid("ArrowDown", 1), 1 + ICON_COLUMNS);
  assert.equal(moveInGrid("ArrowUp", 1), 1);
  assert.equal(moveInGrid("ArrowLeft", 0), 0);
  assert.equal(moveInGrid("ArrowDown", AUTOMATION_ICONS.length - 1), AUTOMATION_ICONS.length - 1);
  assert.equal(moveInGrid("End", 3), AUTOMATION_ICONS.length - 1);
  assert.equal(moveInGrid("a", 3), null);
});
