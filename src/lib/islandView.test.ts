import assert from "node:assert/strict";
import { test } from "node:test";
import { pickIsland, type IslandFacts } from "./islandView.ts";

const NOTHING: IslandFacts = { opened: false, asking: false, working: false, agents: false, git: false, merged: false };
const chip = (facts: Partial<IslandFacts>) => pickIsland({ ...NOTHING, ...facts }).chip;

test("nothing to show, no island", () => {
  assert.equal(chip({}), null);
});

test("a question goes before the sub-agents and git", () => {
  assert.equal(chip({ asking: true, working: true, agents: true }), "question");
  assert.equal(chip({ asking: true, git: true, merged: true }), "question");
});

test("while an agent works, only its sub-agents show", () => {
  assert.equal(chip({ working: true, agents: true, git: true }), "agents");
  assert.equal(chip({ working: true, git: true, merged: true }), null);
});

test("idle, the next git step goes before the merged branch", () => {
  assert.equal(chip({ git: true, merged: true }), "git");
  assert.equal(chip({ merged: true }), "fresh");
});

test("an opened sub-agent covers what is due, which closing it gives back", () => {
  assert.deepEqual(pickIsland({ ...NOTHING, opened: true, git: true }), { chip: "git", covered: true });
  assert.deepEqual(pickIsland({ ...NOTHING, opened: true, asking: true }), { chip: "question", covered: true });
});

test("with nothing due, the opened sub-agent is the island", () => {
  assert.deepEqual(pickIsland({ ...NOTHING, opened: true }), { chip: "agent", covered: true });
  assert.equal(chip({ opened: true, working: true }), "agent");
});
