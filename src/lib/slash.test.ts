import assert from "node:assert/strict";
import { test } from "node:test";
import {
  holdHighlight,
  nextReveal,
  recentSkills,
  recordSkills,
  sentSkills,
  slashSections,
  toggleFold,
  visibleRows,
  type SlashSection,
} from "./slash.ts";
import type { Skill, SkillScope } from "./types.ts";

const skill = (name: string, scope: SkillScope): Skill => ({ name, scope, description: "" });
// The order Rust lists them in: global, project, built-in.
const skills = [skill("ship", "global"), skill("deploy", "project"), skill("dataviz", "builtin"), skill("debug", "builtin")];

const names = (sections: SlashSection[]) => sections.map((s) => [s.id, s.items.map((i) => i.name)]);
const rows = (sections: SlashSection[]) => visibleRows(sections).map((r) => (r.kind === "heading" ? `# ${r.section}` : r.item.name));

test("sections go commands, recently used, built-in, project, global", () => {
  const sections = slashSections(skills, "", { commands: true, recent: ["ship", "dataviz"] });
  assert.deepEqual(names(sections), [
    ["commands", ["clean", "summarize", "usage"]],
    ["recent", ["ship", "dataviz"]],
    ["builtin", ["dataviz", "debug"]],
    ["project", ["deploy"]],
    ["global", ["ship"]],
  ]);
  assert.deepEqual(
    sections.map((s) => s.title),
    ["Commands", "Recently used", "Built-in", "Project", "Global"],
  );
});

test("empty sections are left out", () => {
  const sections = slashSections([skill("deploy", "project")], "", { commands: false });
  assert.deepEqual(names(sections), [["project", ["deploy"]]]);
  assert.deepEqual(slashSections(skills, "zzz", { commands: true, recent: ["ship"] }), []);
});

test("a folded section keeps its rows but the arrows skip them", () => {
  const sections = slashSections(skills, "", { commands: false, folded: ["builtin", "global"] });
  assert.deepEqual(
    sections.map((s) => [s.id, s.open, s.items.length]),
    [
      ["builtin", false, 2],
      ["project", true, 1],
      ["global", false, 1],
    ],
  );
  assert.deepEqual(rows(sections), ["# builtin", "# project", "deploy", "# global"]);
});

test("commands and recently used have no title row and never fold", () => {
  const sections = slashSections(skills, "", { commands: true, recent: ["ship"], folded: ["global"] });
  assert.deepEqual(rows(sections).slice(0, 5), ["clean", "summarize", "usage", "ship", "# builtin"]);
});

test("a query shows the matches of folded sections, without title rows", () => {
  const sections = slashSections(skills, "d", { commands: false, folded: ["builtin", "project", "global"] });
  assert.deepEqual(
    sections.map((s) => [s.id, s.open, s.toggles]),
    [
      ["builtin", true, false],
      ["project", true, false],
    ],
  );
  assert.deepEqual(rows(sections), ["dataviz", "debug", "deploy"]);
});

test("every row has its own key, also a skill listed twice", () => {
  const both = [skill("ship", "global"), skill("ship", "project")];
  const keys = visibleRows(slashSections(both, "", { commands: true, recent: ["ship"] })).map((r) => r.key);
  assert.equal(new Set(keys).size, keys.length);
});

test("recently used shows the available ones, newest first, five at most", () => {
  const many = ["a", "b", "c", "d", "e", "f", "g"].map((n) => skill(n, "project"));
  const recent = ["gone", "g", "f", "e", "d", "c", "b", "a"];
  assert.deepEqual(
    recentSkills(recent, many).map((s) => s.name),
    ["g", "f", "e", "d", "c"],
  );
});

test("a name in two scopes is recent once, as the global one", () => {
  const both = [skill("ship", "global"), skill("ship", "project")];
  assert.deepEqual(recentSkills(["ship"], both), [both[0]]);
});

test("sent skills go to the front, once each, and the list is capped", () => {
  assert.deepEqual(recordSkills(["a", "b", "c"], ["c", "d"]), ["c", "d", "a", "b"]);
  const full = Array.from({ length: 40 }, (_, i) => `s${i}`);
  const next = recordSkills(full, ["new"]);
  assert.equal(next.length, 30);
  assert.equal(next[0], "new");
});

test("the skills of a message are the known tokens in it", () => {
  assert.deepEqual(sentSkills("run /deploy, then /ship and /deploy /nope src/ship", skills), ["deploy", "ship"]);
  assert.deepEqual(sentSkills("no skills", skills), []);
});

const list = (query: string, folded: SkillScope[], all = skills) => slashSections(all, query, { commands: false, folded });

test("only a section the user unfolds is scrolled into view", () => {
  assert.equal(nextReveal(null, list("", ["builtin"]), list("", [])), "builtin");
  // Still pending while its fold runs and the list renders again.
  assert.equal(nextReveal("builtin", list("", []), list("", [])), "builtin");
});

test("a query that opens folded sections scrolls to none", () => {
  assert.equal(nextReveal(null, list("", ["builtin"]), list("d", ["builtin"])), null);
  assert.equal(nextReveal("project", list("", []), list("d", [])), null);
  // Nor does clearing it, which folds them again.
  assert.equal(nextReveal(null, list("d", ["builtin"]), list("", ["builtin"])), null);
});

test("the highlight stays on its row when rows arrive above it", () => {
  const early = visibleRows(list("d", [], [skill("deploy", "project")]));
  const first = holdHighlight(early, "d", null);
  assert.equal(first.index, 0);
  // The built-in skills come in late, above the highlighted row.
  const late = visibleRows(list("d", []));
  const next = holdHighlight(late, "d", first.held);
  assert.equal(late[next.index]?.key, early[0]?.key);
  assert.equal(next.index, 2);
  assert.equal(next.held, first.held);
});

test("the highlight goes to the first row for another query or once its row is gone", () => {
  const rows = visibleRows(list("", []));
  const held = { query: "", key: rows[2]!.key };
  assert.equal(holdHighlight(rows, "", held).index, 2);
  assert.deepEqual(holdHighlight(rows, "de", held), { index: 0, held: { query: "de", key: rows[0]!.key } });
  assert.equal(holdHighlight(rows, "", { query: "", key: "gone" }).index, 0);
  assert.deepEqual(holdHighlight([], "", held), { index: 0, held: null });
});

test("folding a section toggles it", () => {
  assert.deepEqual(toggleFold([], "project"), ["project"]);
  assert.deepEqual(toggleFold(["project", "global"], "project"), ["global"]);
});
