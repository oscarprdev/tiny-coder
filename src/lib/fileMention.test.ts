import assert from "node:assert/strict";
import { test } from "node:test";
import { fileMention } from "./fileMention.ts";

const ROOT = "/Users/me/app";
const at = (path: string, line: number | null = null) => ({ path, line });
const mention = (text: string) => fileMention(text, ROOT);

test("names and paths that could be files", () => {
  assert.deepEqual(mention("Markdown.tsx"), at("Markdown.tsx"));
  assert.deepEqual(mention("src/lib/navigate.ts"), at("src/lib/navigate.ts"));
  assert.deepEqual(mention("./src/main.rs"), at("src/main.rs"));
  assert.deepEqual(mention("app/(auth)/[id]/page.tsx"), at("app/(auth)/[id]/page.tsx"));
  assert.deepEqual(mention("routes/@modal/+page.svelte"), at("routes/@modal/+page.svelte"));
  for (const name of ["Makefile", "Dockerfile", ".gitignore", ".env", "src-tauri/Cargo.toml"]) {
    assert.deepEqual(mention(name), at(name));
  }
});

test("the first line of a position", () => {
  assert.deepEqual(mention("src/a.ts:25"), at("src/a.ts", 25));
  assert.deepEqual(mention("a.ts:12:3"), at("a.ts", 12));
  assert.deepEqual(mention("a.ts:12-18"), at("a.ts", 12));
  assert.deepEqual(mention("a.ts#L12"), at("a.ts", 12));
  assert.deepEqual(mention("a.ts#L12-L18"), at("a.ts", 12));
  assert.deepEqual(mention("Makefile:3"), at("Makefile", 3));
});

test("absolute paths only inside the root", () => {
  assert.deepEqual(mention("/Users/me/app/src/a.ts:2"), at("src/a.ts", 2));
  assert.equal(mention("/Users/me/other/a.ts"), null);
  assert.equal(mention("/etc/hosts.allow"), null);
});

test("a %xx stays as written", () => {
  assert.deepEqual(mention("a%20b.ts"), at("a%20b.ts"));
});

test("what is not a file", () => {
  const not = [
    "",
    "brew upgrade node",
    "git",
    "useState",
    "LICENSE",
    "src/lib",
    "src/lib/",
    "1.2.3",
    "../a.ts",
    "~/a.ts",
    "https://example.com/a.js",
    "file:///Users/me/app/a.ts",
    "*.ts",
    "a?.b",
    "src/{a,b}.ts",
    "a|b.ts",
    "<App.tsx>",
    "$HOME/a.sh",
    "a.ts;",
    "a&b.ts",
    '"a.ts"',
    "'a.ts'",
    "key=value.ts",
    "a,b.ts",
    "console.log()",
    "std::fs",
    "localhost:3000",
    "a.ts:abc",
  ];
  for (const text of not) assert.equal(mention(text), null, text);
});
