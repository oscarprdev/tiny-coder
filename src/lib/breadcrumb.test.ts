import assert from "node:assert/strict";
import { test } from "node:test";
import { crumbForm, crumbTrail, isOnPath, splitCrumbs } from "./breadcrumb.ts";

const deep = splitCrumbs("src/components/panel/FilesView.tsx").folders;
const src = { name: "src", path: "src" };
const components = { name: "components", path: "src/components" };
const panel = { name: "panel", path: "src/components/panel" };

test("a path splits into its folders and the file name", () => {
  assert.deepEqual(splitCrumbs("src/components/panel/FilesView.tsx"), {
    folders: [src, components, panel],
    name: "FilesView.tsx",
  });
});

test("a file at the root has no folders", () => {
  assert.deepEqual(splitCrumbs("README.md"), { folders: [], name: "README.md" });
});

test("the full trail has a crumb per folder", () => {
  assert.deepEqual(crumbTrail(deep, "full"), [
    { kind: "folder", folder: src },
    { kind: "folder", folder: components },
    { kind: "folder", folder: panel },
  ]);
});

test("the short trail keeps the first folder and gathers the rest", () => {
  assert.deepEqual(crumbTrail(deep, "short"), [
    { kind: "folder", folder: src },
    { kind: "more", folders: [components, panel] },
  ]);
});

test("one folder has nothing to gather", () => {
  assert.deepEqual(crumbTrail([src], "short"), [{ kind: "folder", folder: src }]);
});

test("the icon stands for every folder of the path", () => {
  assert.deepEqual(crumbTrail(deep, "icon"), [{ kind: "icon", folders: [src, components, panel] }]);
});

test("a root file has no trail in any form", () => {
  assert.deepEqual(crumbTrail([], "full"), []);
  assert.deepEqual(crumbTrail([], "short"), []);
  assert.deepEqual(crumbTrail([], "icon"), []);
});

test("the widest form that fits is used", () => {
  assert.equal(crumbForm(400, 300, 200), "full");
  assert.equal(crumbForm(300, 300, 200), "full");
  assert.equal(crumbForm(299, 300, 200), "short");
  assert.equal(crumbForm(200, 300, 200), "short");
  assert.equal(crumbForm(199, 300, 200), "icon");
});

test("a short trail wider than the full one never hides a full one that fits", () => {
  assert.equal(crumbForm(200, 190, 210), "full");
});

test("the open file and the folders above it are on its path", () => {
  const open = "src/components/panel/FilesView.tsx";
  assert.equal(isOnPath("src", open), true);
  assert.equal(isOnPath("src/components/panel", open), true);
  assert.equal(isOnPath(open, open), true);
  assert.equal(isOnPath("src/comp", open), false);
  assert.equal(isOnPath("src/components/panel/FilesView", open), false);
  assert.equal(isOnPath("lib", open), false);
});
