import assert from "node:assert/strict";
import { test } from "node:test";
import { candidatesFor, targetAt } from "./navigate.ts";

const at = (value: string, needle: string, path = "src/a/file.ts") => targetAt(value, value.lastIndexOf(needle), path);

test("relative specifiers", () => {
  assert.equal(candidatesFor("./b", "src/a/file.ts")[0], "src/a/b");
  assert.ok(candidatesFor("../b", "src/a/file.ts").includes("src/b/index.tsx"));
  assert.deepEqual(candidatesFor("./x.css", "src/a/file.ts"), ["src/a/x.css"]);
  assert.equal(candidatesFor("./x.js", "src/a/file.ts")[0], "src/a/x.ts");
  assert.deepEqual(candidatesFor("../../../x", "src/a/file.ts"), []);
  assert.deepEqual(candidatesFor("react", "src/a/file.ts"), []);
  assert.ok(candidatesFor("@/lib/x", "web/src/a/file.ts").includes("web/src/lib/x.ts"));
});

test("specifiers in imports only", () => {
  assert.equal(at('import { a } from "./b";', "./b")?.specifier, true);
  assert.equal(at('const x = "./b";', "./b"), null);
  assert.equal(at('const m = await import("./b");', "./b")?.specifier, true);
});

test("imported names", () => {
  const multi = 'import def, {\n  one,\n  two as other,\n} from "./b";\ndef(one, other);';
  assert.equal(at(multi, "def")?.name, "default");
  assert.equal(at(multi, "one")?.name, "one");
  assert.equal(at(multi, "other")?.name, "two");
  assert.equal(at('import * as ns from "./b";\nns.thing();', "thing")?.name, "thing");
  assert.equal(at('import * as ns from "./b";\nns.thing();', "ns")?.name, null);
  assert.equal(at('import type { T } from "./b";\nlet x: T;', "T")?.candidates[0], "src/a/b");
  assert.equal(at('export { q } from "./b";', "q")?.candidates[0], "src/a/b");
  assert.equal(at('const { a: b } = require("./c");\nb();', "b(")?.name, "a");
  assert.equal(at('import React from "react";\nReact;', "React")?.external, true);
});

test("nothing to follow", () => {
  assert.equal(at("const a = 12;", "12"), null);
  assert.equal(at("const a = 1;", "const"), null);
  assert.equal(at("// call foo", "foo"), null);
  assert.equal(at('log("foo");', "foo"), null);
  assert.equal(at("log(`x ${foo}`);", "foo")?.name, "foo");
});

test("keywords are those of the file's language", () => {
  assert.equal(at("match(a);", "match")?.name, "match");
  assert.equal(at("match a {}", "match", "src/a.rs"), null);
  assert.equal(at("def(a)", "def", "a.py"), null);
  assert.equal(at("select {}", "select", "a.go"), null);
  assert.equal(at("def a", "def", "a.rb"), null);
});

test("rust modules", () => {
  assert.deepEqual(at("pub mod git;", "git", "src/services/mod.rs")?.candidates, ["src/services/git.rs", "src/services/git/mod.rs"]);
});
