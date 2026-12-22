import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { defaultLabel, fontChoices, type FontOverrides, fontRows, fontVariables, parseFontOverrides, quoteFamily, withFont } from "./fonts.ts";

const none = { "--font": null, "--mono": null, "--terminal-font": null };

test("nothing saved means no overrides", () => {
  assert.deepEqual(parseFontOverrides(null), {});
  assert.deepEqual(parseFontOverrides("not json"), {});
  assert.deepEqual(parseFontOverrides("null"), {});
  assert.deepEqual(parseFontOverrides('"Menlo"'), {});
});

test("only known roles with a usable family are read", () => {
  const raw = JSON.stringify({ interface: "Geist", code: "  ", terminal: 4, other: "Menlo" });
  assert.deepEqual(parseFontOverrides(raw), { interface: "Geist" });
  assert.deepEqual(parseFontOverrides(JSON.stringify({ code: "Bad\nFont", terminal: "Dank Mono" })), { terminal: "Dank Mono" });
});

test("a family name is quoted so it cannot end the string", () => {
  assert.equal(quoteFamily("JetBrains Mono"), '"JetBrains Mono"');
  assert.equal(quoteFamily('O"Neil\\Sans'), '"O\\"Neil\\\\Sans"');
});

test("without overrides the stylesheet's own stacks stay", () => {
  assert.deepEqual(fontVariables({}), none);
});

test("a chosen family goes before the default it falls back to", () => {
  assert.deepEqual(fontVariables({ interface: "Geist", code: "Dank Mono", terminal: "Menlo" }), {
    "--font": '"Geist", var(--font-default)',
    "--mono": '"Dank Mono", var(--mono-default)',
    // The terminal's default is what Code uses.
    "--terminal-font": '"Menlo", var(--mono)',
  });
});

test("picking sets a role and Default clears it", () => {
  const picked = withFont({ code: "Menlo" }, "interface", "Geist");
  assert.deepEqual(picked, { code: "Menlo", interface: "Geist" });
  assert.deepEqual(withFont(picked, "code", null), { interface: "Geist" });
});

const families = [
  { name: "Arial", monospace: false },
  { name: "IBM Plex Mono", monospace: true },
  { name: "Menlo", monospace: true },
  { name: "Monaco", monospace: true },
];
const names = (list: { name: string }[]) => list.map((f) => f.name);

test("code and terminal only offer monospaced families", () => {
  assert.deepEqual(names(fontChoices(families, "interface", "")), ["Arial", "IBM Plex Mono", "Menlo", "Monaco"]);
  assert.deepEqual(names(fontChoices(families, "code", "")), ["IBM Plex Mono", "Menlo", "Monaco"]);
  assert.deepEqual(names(fontChoices(families, "terminal", "")), ["IBM Plex Mono", "Menlo", "Monaco"]);
});

test("a search ignores case and lists names that start with it first", () => {
  assert.deepEqual(names(fontChoices(families, "code", " MON ")), ["Monaco", "IBM Plex Mono"]);
  assert.deepEqual(names(fontChoices(families, "interface", "zz")), []);
});

test("a picker starts with the default entry", () => {
  assert.equal(defaultLabel("interface"), "Default");
  assert.equal(defaultLabel("code"), "Default");
  assert.equal(defaultLabel("terminal"), "Same as Code");
  assert.deepEqual(fontRows(families, "code", ""), [null, "IBM Plex Mono", "Menlo", "Monaco"]);
});

test("a search keeps the default entry only when it names it", () => {
  assert.deepEqual(fontRows(families, "code", "men"), ["Menlo"]);
  assert.deepEqual(fontRows(families, "code", "def"), [null]);
  assert.deepEqual(fontRows(families, "terminal", "same"), [null]);
});

/** Runs the script `index.html` applies before the first paint, against a fake page. */
function prePaint(saved: Record<string, string>): Record<string, string> {
  const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
  const set: Record<string, string> = {};
  const document = {
    documentElement: { dataset: {}, style: { setProperty: (name: string, value: string) => (set[name] = value) } },
    querySelector: () => ({ setAttribute: () => {} }),
  };
  const localStorage = { getItem: (key: string) => saved[key] ?? null };
  new Function("document", "localStorage", script)(document, localStorage);
  return set;
}

test("index.html applies the same stacks before the first paint", () => {
  const cases: FontOverrides[] = [{}, { interface: "Geist" }, { interface: 'O"Neil\\Sans', code: "Dank Mono", terminal: "Menlo" }];
  for (const overrides of cases) {
    const expected = Object.fromEntries(Object.entries(fontVariables(overrides)).filter(([, value]) => value !== null));
    assert.deepEqual(prePaint({ "tiny-coder:fonts": JSON.stringify(overrides) }), expected);
  }
  assert.deepEqual(prePaint({ "tiny-coder:fonts": "not json" }), {});
});
