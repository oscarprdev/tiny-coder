import { test } from "node:test";
import assert from "node:assert/strict";
import {
  galleryItems,
  galleryProjects,
  galleryView,
  PAGE_SIZE,
  pageOf,
  removedCount,
  templatesLeft,
  toggled,
  type GalleryMarks,
  type GalleryView,
} from "./automationGallery.ts";
import { TEMPLATES } from "./automationTemplates.ts";
import type { Automation } from "./types";

const marks = (given: Partial<GalleryMarks> = {}): GalleryMarks => ({
  bookmarkedAutomations: [],
  bookmarkedTemplates: [],
  removedTemplates: [],
  ...given,
});
const automation = (id: string, given: Partial<Automation> = {}) =>
  ({ id, name: id, prompt: "", paused: false, createdAt: 0, nextRunAt: null, projectId: "p", worktreeId: null, runs: [], ...given }) as Automation;

interface Shows {
  view?: Partial<GalleryView>;
  list?: Automation[];
  marks?: Partial<GalleryMarks>;
  registered?: string[] | null;
}

/** The ids of what shows, a template's with a `#`. */
function shows({ view, list = [], marks: given, registered = [] }: Shows) {
  const all: GalleryView = { filter: "all", projectId: null, query: "", ...view };
  return galleryItems(all, list, marks(given), registered, (f) => `${f.projectId}-name`).map((item) =>
    item.kind === "automation" ? item.automation.id : `#${item.template.id}`,
  );
}

const list = [
  automation("oldDraft", { paused: true, createdAt: 1 }),
  automation("later", { createdAt: 2, nextRunAt: 20 }),
  automation("newDraft", { paused: true, createdAt: 3, projectId: "q" }),
  automation("never", { createdAt: 4 }),
  automation("sooner", { createdAt: 5, nextRunAt: 10, moreTargets: [{ projectId: "q", worktreeId: "w", threadId: null }] }),
];

test("toggling adds an id once and takes it away again", () => {
  assert.deepEqual(toggled(["a"], "b"), ["a", "b"]);
  assert.deepEqual(toggled(["a", "b"], "a"), ["b"]);
});

test("All has every automation and no template: the ready ones by next run, then the drafts, newest first", () => {
  assert.deepEqual(shows({ list }), ["sooner", "later", "never", "newDraft", "oldDraft"]);
  assert.equal(list[0]?.id, "oldDraft");
});

test("Ready and Draft are by status, Bookmarked has what is marked, each in the same order", () => {
  assert.deepEqual(shows({ view: { filter: "ready" }, list }), ["sooner", "later", "never"]);
  assert.deepEqual(shows({ view: { filter: "draft" }, list }), ["newDraft", "oldDraft"]);
  const given = { bookmarkedAutomations: ["oldDraft", "later", "gone"], bookmarkedTemplates: ["fixTests"] };
  assert.deepEqual(shows({ view: { filter: "bookmarked" }, list, marks: given }), ["later", "oldDraft", "#fixTests"]);
});

test("Templates has the templates and no automation", () => {
  assert.deepEqual(shows({ view: { filter: "templates" }, list }), TEMPLATES.map((t) => `#${t.id}`));
});

test("a project takes what has any of its folders, and no template", () => {
  assert.deepEqual(shows({ view: { projectId: "q" }, list }), ["sooner", "newDraft"]);
  assert.deepEqual(shows({ view: { projectId: "q", filter: "draft" }, list }), ["newDraft"]);
  assert.deepEqual(shows({ view: { projectId: "q", query: "tests" }, list }), []);
  assert.deepEqual(shows({ view: { projectId: "q", filter: "templates" }, list }), []);
});

test("a search has to match every word, in any order and case, and adds the templates to All", () => {
  const own = [automation("mine", { name: "Nightly tests", prompt: "Fix the failing ones" })];
  const found = (query: string) => shows({ view: { query }, list: own });
  assert.deepEqual(found("  TESTS  failing ").slice(0, 2), ["mine", "#fixTests"]);
  assert.deepEqual(found("nightly p-name"), ["mine"]);
  assert.deepEqual(found("failing nothinglikeit"), []);
  assert.deepEqual(shows({ view: { query: "tests", filter: "ready" }, list: own }), ["mine"]);
});

test("a removed or registered template is not listed, and a removed one is counted", () => {
  const removed = { removedTemplates: ["fixTests", "goneInThisVersion"] };
  assert.ok(!shows({ view: { filter: "templates" }, marks: removed }).includes("#fixTests"));
  assert.ok(!shows({ view: { query: "failing tests" }, marks: removed }).includes("#fixTests"));
  assert.ok(!shows({ view: { filter: "templates" }, registered: ["standup"] }).includes("#standup"));
  assert.equal(removedCount(marks(removed)), 1);
  assert.equal(templatesLeft(marks(removed), ["standup"]).length, TEMPLATES.length - 2);
  // Until it is read which have an automation, none shows rather than one that has.
  assert.deepEqual(templatesLeft(marks(), null), []);
});

test("the projects to filter by are those some automation runs in, when there are two", () => {
  const projects = [{ id: "p" }, { id: "q" }, { id: "idle" }];
  assert.deepEqual(galleryProjects(list, projects), [{ id: "p" }, { id: "q" }]);
  assert.deepEqual(galleryProjects([automation("a")], projects), []);
});

test("a filter or a project that is gone reads as all of them", () => {
  const projects = [{ id: "p" }, { id: "q" }];
  assert.deepEqual(galleryView("templates", "q", true, projects), { filter: "templates", projectId: "q" });
  assert.deepEqual(galleryView("templates", "gone", false, projects), { filter: "all", projectId: null });
  assert.deepEqual(galleryView("draft", "p", false, []), { filter: "draft", projectId: null });
});

test("a page has six, and one past the end is the last", () => {
  const items = Array.from({ length: 14 }, (_, i) => i);
  assert.equal(PAGE_SIZE, 6);
  assert.deepEqual(pageOf(items, 0), { shown: [0, 1, 2, 3, 4, 5], page: 0, pages: 3 });
  assert.deepEqual(pageOf(items, 2), { shown: [12, 13], page: 2, pages: 3 });
  assert.deepEqual(pageOf(items, 7), { shown: [12, 13], page: 2, pages: 3 });
  assert.deepEqual(pageOf([], 1), { shown: [], page: 0, pages: 1 });
});
