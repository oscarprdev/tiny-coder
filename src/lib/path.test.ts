import assert from "node:assert/strict";
import { test } from "node:test";
import { relativePath } from "./path.ts";

test("an absolute path inside the folder is made relative", () => {
  assert.equal(relativePath("/code/app/src/a.ts", "/code/app"), "src/a.ts");
  assert.equal(relativePath("/code/app/src/a.ts", "/code/app/"), "src/a.ts");
});

test("a relative path stays, without its leading ./", () => {
  assert.equal(relativePath("src/a.ts", "/code/app"), "src/a.ts");
  assert.equal(relativePath("./src/a.ts", "/code/app"), "src/a.ts");
});

test("nothing outside the folder has a relative path", () => {
  assert.equal(relativePath("/code/other/a.ts", "/code/app"), null);
  assert.equal(relativePath("/code/application/a.ts", "/code/app"), null);
  assert.equal(relativePath("/code/app", "/code/app"), null);
  assert.equal(relativePath("../a.ts", "/code/app"), null);
  assert.equal(relativePath("/code/app/src/../../a.ts", "/code/app"), null);
  assert.equal(relativePath("", "/code/app"), null);
});

test("names are taken as written, with no decoding", () => {
  assert.equal(relativePath("a%20b.ts:3", "/code/app"), "a%20b.ts:3");
});
