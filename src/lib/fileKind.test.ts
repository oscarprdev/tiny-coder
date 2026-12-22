import assert from "node:assert/strict";
import { test } from "node:test";
import { fileKind } from "./fileKind.ts";

test("the extension says the kind, whatever its case and folder", () => {
  assert.equal(fileKind("src/App.tsx"), "tsx");
  assert.equal(fileKind("src/lib/ipc.ts"), "ts");
  assert.equal(fileKind("a.mjs"), "js");
  assert.equal(fileKind("a.JSX"), "jsx");
  assert.equal(fileKind("src-tauri/src/lib.rs"), "rust");
  assert.equal(fileKind("main.go"), "go");
  assert.equal(fileKind("x.py"), "python");
  assert.equal(fileKind("app.css"), "css");
  assert.equal(fileKind("index.html"), "html");
  assert.equal(fileKind("tsconfig.json"), "json");
  assert.equal(fileKind("README.md"), "markdown");
  assert.equal(fileKind("Cargo.toml"), "config");
  assert.equal(fileKind("ci.yaml"), "config");
  assert.equal(fileKind("run.sh"), "shell");
  assert.equal(fileKind("shot.PNG"), "image");
  assert.equal(fileKind("app-icon.svg"), "svg");
});

test("some names say more than their extension", () => {
  assert.equal(fileKind("package.json"), "package");
  assert.equal(fileKind("package-lock.json"), "lock");
  assert.equal(fileKind("pnpm-lock.yaml"), "lock");
  assert.equal(fileKind("src-tauri/Cargo.lock"), "lock");
  assert.equal(fileKind("Dockerfile"), "docker");
  assert.equal(fileKind("Dockerfile.dev"), "docker");
  assert.equal(fileKind("docker-compose.yml"), "docker");
  assert.equal(fileKind(".env"), "env");
  assert.equal(fileKind(".env.local"), "env");
  assert.equal(fileKind(".gitignore"), "git");
  assert.equal(fileKind("a/.gitattributes"), "git");
  assert.equal(fileKind("Makefile"), "shell");
});

test("anything else is unknown, also names a plain object would answer to", () => {
  assert.equal(fileKind("LICENSE"), "unknown");
  assert.equal(fileKind("a.zzz"), "unknown");
  assert.equal(fileKind("constructor"), "unknown");
  assert.equal(fileKind("a.constructor"), "unknown");
  assert.equal(fileKind("src.ts/LICENSE"), "unknown");
});
