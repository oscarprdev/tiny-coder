import assert from "node:assert/strict";
import { test } from "node:test";
import { COMMANDS, commandFor, effectiveCombo } from "./shortcuts.ts";

test("⇧⌘A opens Automations", () => {
  assert.equal(commandFor("shift+meta+a", {}), "openAutomations");
});

test("no two commands ship with the same combo", () => {
  const combos = COMMANDS.map((c) => effectiveCombo(c.id, {}));
  assert.equal(new Set(combos).size, combos.length);
});

test("a combo saved for an older command wins over the new default", () => {
  assert.equal(commandFor("shift+meta+a", { newThread: "shift+meta+a" }), "newThread");
});
