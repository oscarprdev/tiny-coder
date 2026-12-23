import { test } from "node:test";
import assert from "node:assert/strict";
import { PROJECT_COLORS, projectColors } from "./projectColors.ts";

const projects = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `project-${i}`, addedAt: i }));

test("projects have a colour each while there are enough", () => {
  const colors = [...projectColors(projects(PROJECT_COLORS)).values()];
  assert.deepEqual(colors.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test("another project changes no colour of those before it", () => {
  const all = projectColors(projects(20));
  for (let count = 1; count < 20; count++) {
    for (const [id, color] of projectColors(projects(count))) assert.equal(all.get(id), color);
  }
  // The second round shares them out as evenly as the first.
  const second = projects(16).slice(8).map((p) => all.get(p.id));
  assert.equal(new Set(second).size, PROJECT_COLORS);
});

test("the order they are listed in says nothing", () => {
  const list = projects(6);
  assert.deepEqual([...projectColors([...list].reverse())].sort(), [...projectColors(list)].sort());
});
