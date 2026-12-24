import { test } from "node:test";
import assert from "node:assert/strict";
import { galleryItems, type GalleryMarks } from "./automationGallery.ts";
import { TEMPLATES } from "./automationTemplates.ts";
import { coalesced, eachOf, linkedTo, movedBookmarks, templateInput, unregistered } from "./templateRegistration.ts";
import type { Automation } from "./types";

const marks = (given: Partial<GalleryMarks> = {}): GalleryMarks => ({
  bookmarkedAutomations: [],
  bookmarkedTemplates: [],
  removedTemplates: [],
  ...given,
});
const ids = (list: { id: string }[]) => list.map((t) => t.id);
const template = (id: string) => TEMPLATES.find((t) => t.id === id)!;
const defaults = { timezone: "Europe/Madrid", projectId: "p", model: "sonnet", effort: "high", permission: "full" } as const;

test("a template is saved as its filled form would be, in the project's own folder", () => {
  assert.deepEqual(templateInput(template("standup"), defaults), {
    name: "Stand-up notes",
    prompt: template("standup").prompt,
    cron: "30 8 * * mon,tue,wed,thu,fri",
    timezone: "Europe/Madrid",
    projectId: "p",
    worktreeId: null,
    threadId: null,
    moreTargets: [],
    reuseThread: false,
    branch: "current",
    model: "sonnet",
    effort: "high",
    permission: "editShell",
    notify: "all",
    paused: true,
  });
});

test("its permission is what it needs, never less than Edit nor the last one picked", () => {
  const of = (id: string, model: string) => templateInput(template(id), { ...defaults, model }).permission;
  assert.equal(of("findSecrets", "openai:gpt"), "edit");
  assert.equal(of("findSecrets", "cursor:auto"), "full");
  assert.equal(of("missingTests", "sonnet"), "edit");
  assert.equal(of("fixTests", "sonnet"), "full");
});

test("every template keeps its schedule, name and prompt", () => {
  for (const t of TEMPLATES) {
    const input = templateInput(t, defaults);
    assert.equal(input.cron, t.cron, t.id);
    assert.equal(input.name, t.name);
    assert.equal(input.prompt, t.prompt);
  }
});

test("neither a registered template nor a removed one is registered", () => {
  const pending = ids(unregistered(["standup"], ["changelog"]));
  assert.equal(pending.length, TEMPLATES.length - 2);
  assert.ok(!pending.includes("standup") && !pending.includes("changelog"));
});

test("a registered template has no card, under no filter nor in a search", () => {
  const bookmarked = marks({ bookmarkedTemplates: ["fixTests"] });
  const has = (filter: "all" | "bookmarked" | "templates", query: string, registered: string[]) =>
    galleryItems({ filter, projectId: null, query }, [], bookmarked, registered, () => "").some((i) => i.kind === "template" && i.template.id === "fixTests");
  for (const [filter, query] of [["templates", ""], ["bookmarked", ""], ["all", "failing tests"]] as const) {
    assert.ok(has(filter, query, []));
    assert.ok(!has(filter, query, ["fixTests"]));
  }
});

test("a template's bookmark moves to its automation, once", () => {
  const list = [{ id: "a", template: "fixTests" }, { id: "b" }] as Automation[];
  const moved = movedBookmarks(marks({ bookmarkedAutomations: ["b"], bookmarkedTemplates: ["fixTests", "standup"] }), list);
  assert.deepEqual(moved, { bookmarkedAutomations: ["b", "a"], bookmarkedTemplates: ["standup"] });
  assert.equal(movedBookmarks(marks(moved!), list), null);
  // Already bookmarked by hand: it stays one.
  const both = marks({ bookmarkedAutomations: ["a"], bookmarkedTemplates: ["fixTests"] });
  assert.deepEqual(movedBookmarks(both, list), { bookmarkedAutomations: ["a"], bookmarkedTemplates: [] });
});

test("one that fails doesn't stop the others, and the first failure is told", async () => {
  const done: number[] = [];
  const failure = await eachOf([1, 2, 3, 4], async (n) => {
    if (n % 2 === 0) throw new Error(`no ${n}`);
    done.push(n);
  });
  assert.deepEqual(done, [1, 3]);
  assert.equal((failure as Error).message, "no 2");
  assert.equal(await eachOf([1], async () => {}), null);
});

test("calls made while it runs make it run once more, never at the same time", async () => {
  let running = 0;
  let runs = 0;
  const run = coalesced(async () => {
    assert.equal(running++, 0);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    runs++;
  });
  await Promise.all([run(), run(), run()]);
  assert.equal(runs, 2);
  await run();
  assert.equal(runs, 3);
});

test("an automation with a template's prompt is the one it was given to", () => {
  const own = { id: "mine", prompt: " Do it \n", paused: false } as Automation;
  const taken = { id: "other", prompt: "Do it", template: "standup" } as Automation;
  assert.deepEqual(linkedTo([taken, own], "changelog", "Do it"), { ...own, template: "changelog" });
  assert.equal(linkedTo([taken], "changelog", "Do it"), null);
});
