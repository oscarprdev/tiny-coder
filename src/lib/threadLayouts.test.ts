import assert from "node:assert/strict";
import { test } from "node:test";
import { rewriteLayouts, type ShownLayout, showLayout, takeLayout, type ThreadLayout } from "./threadLayouts.ts";

const shown: ShownLayout = {
  panelOpen: true,
  panelExpanded: true,
  panelTab: "files",
  changesScope: "uncommitted",
  selectedFile: { root: "a.ts", other: "o.ts" },
  activeTerminal: { root: "term-1", other: "term-9" },
  fileLine: { root: 12, other: 3 },
};

const layout: ThreadLayout = {
  rootId: "root",
  panelOpen: true,
  panelExpanded: true,
  panelTab: "files",
  changesScope: "uncommitted",
  file: "a.ts",
  terminal: "term-1",
};

test("takes the layout of one folder", () => {
  assert.deepEqual(takeLayout(shown, "root"), layout);
});

test("a folder with nothing open has no file and no terminal", () => {
  const taken = takeLayout(shown, "empty");
  assert.equal(taken.file, null);
  assert.equal(taken.terminal, undefined);
});

test("shows a saved layout and leaves other folders alone", () => {
  const saved: ThreadLayout = { ...layout, panelExpanded: false, panelTab: "terminal", file: "b.ts", terminal: "term-2" };
  assert.deepEqual(showLayout(shown, "root", saved), {
    panelOpen: true,
    panelExpanded: false,
    panelTab: "terminal",
    changesScope: "uncommitted",
    selectedFile: { root: "b.ts", other: "o.ts" },
    activeTerminal: { root: "term-2", other: "term-9" },
    fileLine: { root: null, other: 3 },
  });
});

test("a layout without a terminal keeps the one selected", () => {
  const next = showLayout(shown, "root", { ...layout, terminal: undefined });
  assert.deepEqual(next.activeTerminal, shown.activeTerminal);
});

test("a thread not opened before starts with the panel closed and no file", () => {
  assert.deepEqual(showLayout(shown, "root", undefined), {
    panelOpen: false,
    panelExpanded: false,
    panelTab: "files",
    changesScope: "branch",
    selectedFile: { root: null, other: "o.ts" },
    activeTerminal: shown.activeTerminal,
    fileLine: { root: null, other: 3 },
  });
});

test("rewrites the files of one folder's layouts only", () => {
  const layouts = {
    renamed: layout,
    gone: { ...layout, file: "gone.ts" },
    empty: { ...layout, file: null },
    elsewhere: { ...layout, rootId: "other" },
  };
  const next = rewriteLayouts(layouts, "root", (path) => (path === "gone.ts" ? null : `new/${path}`));
  assert.deepEqual(next, {
    renamed: { ...layout, file: "new/a.ts" },
    gone: { ...layout, file: null },
    empty: { ...layout, file: null },
    elsewhere: { ...layout, rootId: "other" },
  });
});
