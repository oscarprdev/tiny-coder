import { test } from "node:test";
import assert from "node:assert/strict";
import { automationsOf, removedCount, searchTemplates, templatesOf, toggled, type GalleryMarks } from "./automationGallery.ts";
import { shownAutomations } from "./automations.ts";
import { TEMPLATES } from "./automationTemplates.ts";
import type { Automation } from "./types";

const marks = (given: Partial<GalleryMarks> = {}): GalleryMarks => ({
  bookmarkedAutomations: [],
  bookmarkedTemplates: [],
  removedTemplates: [],
  ...given,
});
const ids = (list: { id: string }[]) => list.map((t) => t.id);

test("toggling adds an id once and takes it away again", () => {
  assert.deepEqual(toggled(["a"], "b"), ["a", "b"]);
  assert.deepEqual(toggled(["a", "b"], "a"), ["b"]);
});

test("All has every automation and no template: the ready ones by next run, then the drafts, newest first", () => {
  const list = [
    { id: "oldDraft", paused: true, createdAt: 1, nextRunAt: null },
    { id: "later", paused: false, createdAt: 2, nextRunAt: 20 },
    { id: "newDraft", paused: true, createdAt: 3, nextRunAt: null },
    { id: "never", paused: false, createdAt: 4, nextRunAt: null },
    { id: "sooner", paused: false, createdAt: 5, nextRunAt: 10 },
  ] as Automation[];
  assert.deepEqual(ids(automationsOf("all", list, marks())), ["sooner", "later", "never", "newDraft", "oldDraft"]);
  assert.equal(list[0]?.id, "oldDraft");
  assert.deepEqual(templatesOf("all", marks()), []);
});

test("every template is in the tab of its category", () => {
  const tabs = ["quality", "maintenance", "reports", "security"] as const;
  assert.deepEqual(tabs.flatMap((tab) => ids(templatesOf(tab, marks()))).sort(), ids(TEMPLATES).sort());
  assert.ok(templatesOf("featured", marks()).every((t) => t.featured));
});

test("an automation is in the tab of its category, and in the bookmarks once it is one", () => {
  const list = [
    { id: "a", category: "featured" },
    { id: "b", category: "security" },
    { id: "c", category: "security" },
  ] as Automation[];
  const bookmarked = marks({ bookmarkedAutomations: ["c", "gone"] });
  assert.deepEqual(ids(automationsOf("featured", list, bookmarked)), ["a"]);
  assert.deepEqual(ids(automationsOf("security", list, bookmarked)), ["b", "c"]);
  assert.deepEqual(ids(automationsOf("reports", list, bookmarked)), []);
  assert.deepEqual(ids(automationsOf("bookmarked", list, bookmarked)), ["c"]);
});

test("an automation of a featured template is in Featured and in its own category", () => {
  const list = [
    { id: "a", category: "quality", template: "fixTests" },
    { id: "b", category: "quality", template: "fixTypes" },
  ] as Automation[];
  assert.deepEqual(ids(automationsOf("featured", list, marks())), ["a"]);
  assert.deepEqual(ids(automationsOf("quality", list, marks())), ["a", "b"]);
});

test("a template is found by its category", () => {
  assert.ok(ids(searchTemplates("quality", marks())).includes("fixTests"));
});

test("a removed template leaves its category, the bookmarks and the search until it is restored", () => {
  const all = marks({ bookmarkedTemplates: ["fixTests"] });
  const without = { ...all, removedTemplates: ["fixTests", "goneInThisVersion"] };
  assert.deepEqual(ids(templatesOf("bookmarked", all)), ["fixTests"]);
  assert.deepEqual(templatesOf("bookmarked", without), []);
  assert.ok(!ids(templatesOf("quality", without)).includes("fixTests"));
  assert.ok(ids(searchTemplates("failing tests", all)).includes("fixTests"));
  assert.ok(!ids(searchTemplates("failing tests", without)).includes("fixTests"));
  assert.equal(removedCount(without), 1);
});

test("a search has to match every word, in any order and case", () => {
  assert.ok(ids(searchTemplates("  TESTS  failing ", marks())).includes("fixTests"));
  assert.deepEqual(searchTemplates("failing nothinglikeit", marks()), []);
});

test("an automation is found by its name, its prompt or its place", () => {
  const automation = { id: "a", name: "Nightly", prompt: "Run the audit", category: "reports", paused: false, runs: [] as Automation["runs"] } as Automation;
  const found = (query: string) => shownAutomations([automation], "all", query, () => "tiny / docs").length === 1;
  assert.ok(found("nightly docs AUDIT"));
  assert.ok(found("reports"));
  assert.ok(found("  "));
  assert.ok(!found("nightly weekly"));
  // The category all start with is no word to find one by.
  automation.category = "featured";
  assert.ok(!found("feature"));
});
