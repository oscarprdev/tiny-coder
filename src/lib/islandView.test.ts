import assert from "node:assert/strict";
import { test } from "node:test";
import { isFormStale, pickIsland, takesForm, type FormFacts, type FormTaker, type IslandFacts } from "./islandView.ts";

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

const TAKER: FormTaker = { rootId: "p", branch: "feat", ready: true, mergeable: [7] };
const PLAN = { base: "main", title: "Feat", needsPush: false };

test("the island takes a form only for its folder, branch and pull requests", () => {
  assert.equal(takesForm(TAKER, { rootId: "p", action: "merge", number: 7 }), true);
  assert.equal(takesForm(TAKER, { rootId: "p", action: "merge", number: 8 }), false);
  assert.equal(takesForm(TAKER, { rootId: "q", action: "merge", number: 7 }), false);
  assert.equal(takesForm(TAKER, { rootId: "p", action: "create", branch: "feat", plan: PLAN }), true);
  assert.equal(takesForm(TAKER, { rootId: "p", action: "create", branch: "other", plan: PLAN }), false);
  assert.equal(takesForm({ ...TAKER, ready: false }, { rootId: "p", action: "merge", number: 7 }), false);
});

test("a merge or create form needs no action of the island's", () => {
  const form: FormFacts = { standalone: false, quiet: true, covered: false, actions: 0, gone: false };
  assert.equal(isFormStale(form), true);
  assert.equal(isFormStale({ ...form, standalone: true }), false);
  assert.equal(isFormStale({ ...form, standalone: true, quiet: false }), true);
  assert.equal(isFormStale({ ...form, standalone: true, covered: true }), true);
  assert.equal(isFormStale({ ...form, standalone: true, gone: true }), true);
});
