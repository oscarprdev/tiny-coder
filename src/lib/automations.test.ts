import { test } from "node:test";
import assert from "node:assert/strict";
import { errorField, nameFrom, newForm, withPrompt } from "./automations.ts";
import { neededPermission, permissionNote, TEMPLATES } from "./automationTemplates.ts";
import { fromCron, toCron } from "./schedule.ts";

const length = (text: string) => [...text].length;

test("a name is the prompt's first line with words, without markdown's marks", () => {
  assert.equal(nameFrom("\n\n## Review the commits.\nThen stop."), "Review the commits");
  assert.equal(nameFrom("- Run\tthe   tests"), "Run the tests");
  assert.equal(nameFrom("  \n "), "");
});

test("a long line is cut at a word, within 60 characters", () => {
  const name = nameFrom("Look at every commit of the last seven days and compare them with the docs");
  assert.equal(name, "Look at every commit of the last seven days and compare…");
  assert.equal(length(nameFrom("a".repeat(90))), 60);
  assert.equal(length(nameFrom("🙂".repeat(90))), 60);
  assert.equal(length(nameFrom("b".repeat(60))), 60);
});

test("a template's name stays while the prompt still starts as it did", () => {
  const form = {
    ...newForm({ timezone: "UTC", projectId: "p", worktreeId: null, model: "sonnet", effort: "high", permission: "edit" }),
    name: "Fix failing tests",
    prompt: "Run the tests.\nFix them.",
  };
  assert.equal(withPrompt(form, "Run the tests.\nFix them all.").name, "Fix failing tests");
  assert.equal(withPrompt(form, "Write the docs").name, "");
  assert.equal(withPrompt(form, "").name, "");
});

test("every template can be saved as it is", () => {
  assert.equal(new Set(TEMPLATES.map((t) => t.id)).size, TEMPLATES.length);
  for (const { id, name, prompt, cron, outcome } of TEMPLATES) {
    assert.ok(name.trim() && length(name) <= 60, id);
    assert.ok(prompt.trim(), id);
    assert.notEqual(fromCron(cron).frequency, "custom", id);
    assert.equal(toCron(fromCron(cron)), cron, id);
    if (outcome === "Report") assert.match(prompt, /Don't change any file/, id);
  }
});

test("what a template needs depends on what the provider runs at each level", () => {
  const needs = (outcome: "Report" | "Edits files" | "Runs commands", git = false) =>
    (["claude", "openai", "cursor"] as const).map((provider) => neededPermission({ outcome, git }, provider));
  assert.deepEqual(needs("Report"), ["readOnly", "readOnly", "readOnly"]);
  assert.deepEqual(needs("Report", true), ["editShell", "readOnly", "full"]);
  assert.deepEqual(needs("Edits files"), ["edit", "edit", "edit"]);
  assert.deepEqual(needs("Edits files", true), ["editShell", "edit", "full"]);
  assert.deepEqual(needs("Runs commands"), ["full", "full", "full"]);
});

test("a template says it needs git when its prompt does", () => {
  for (const { id, prompt, git } of TEMPLATES) assert.equal(/\b(git|commits?|changes of the last)\b/.test(prompt.replace("Don't commit.", "")), Boolean(git), id);
});

test("a template's prompt with too little permission says what it needs", () => {
  const prompt = (id: string) => TEMPLATES.find((t) => t.id === id)!.prompt;
  assert.equal(permissionNote(prompt("fixTests"), "edit", "claude"), "Needs Full access: it runs commands.");
  assert.equal(permissionNote(prompt("reviewCommits"), "edit", "cursor"), "Needs Full access: it runs commands.");
  assert.equal(permissionNote(prompt("updateDocs"), "readOnly", "openai"), "Needs Edit: it edits files.");
  assert.equal(permissionNote(prompt("reviewCommits"), "edit", "openai"), null);
  assert.equal(permissionNote(prompt("fixTests"), "full", "claude"), null);
  assert.equal(permissionNote(`${prompt("fixTests")} And more.`, "edit", "claude"), null);
});

test("a refusal of Rust's is told by what it is about", () => {
  assert.equal(errorField("Enter five fields: minute, hour, day of month, month and day of week"), "schedule");
  assert.equal(errorField("That day never comes. Pick another date"), "schedule");
  assert.equal(errorField("Unknown time zone: Mars/Base"), "schedule");
  assert.equal(errorField("Keep the name to 60 characters"), "name");
  assert.equal(errorField("That prompt is too long"), "prompt");
  assert.equal(errorField("That thread is in another folder"), "thread");
  assert.equal(errorField("Something else"), null);
});
