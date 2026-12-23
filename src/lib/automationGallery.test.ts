import { test } from "node:test";
import assert from "node:assert/strict";
import { removedCount, searchTemplates, startTab, templatesOf, toggled, type GalleryMarks } from "./automationGallery.ts";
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

test("the app starts on the bookmarks only when there is one to show", () => {
  assert.equal(startTab(marks()), "featured");
  assert.equal(startTab(marks({ bookmarkedAutomations: ["x"] })), "bookmarked");
  assert.equal(startTab(marks({ bookmarkedTemplates: ["fixTests"] })), "bookmarked");
  assert.equal(startTab(marks({ bookmarkedTemplates: ["fixTests"], removedTemplates: ["fixTests"] })), "featured");
  assert.equal(startTab(marks({ bookmarkedTemplates: ["goneInThisVersion"] })), "featured");
});

test("every template is in the tab of its category", () => {
  const tabs = ["quality", "maintenance", "reports", "security"] as const;
  assert.deepEqual(tabs.flatMap((tab) => ids(templatesOf(tab, marks()))).sort(), ids(TEMPLATES).sort());
  assert.ok(templatesOf("featured", marks()).every((t) => t.featured));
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
  const automation = { id: "a", name: "Nightly", prompt: "Run the audit", paused: false, runs: [] as Automation["runs"] } as Automation;
  const found = (query: string) => shownAutomations([automation], "all", query, () => "tiny / docs").length === 1;
  assert.ok(found("nightly docs AUDIT"));
  assert.ok(found("  "));
  assert.ok(!found("nightly weekly"));
});
