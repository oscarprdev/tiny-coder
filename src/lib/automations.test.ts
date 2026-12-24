import { test } from "node:test";
import assert from "node:assert/strict";
import {
  automationState,
  deleteNotice,
  errorField,
  formOf,
  hasIdleTarget,
  inputOf,
  asSaved,
  lastOutcome,
  nameFrom,
  newForm,
  placesLabel,
  runFolder,
  runTitle,
  shownAutomations,
  targetsOf,
  toggleTarget,
  withPrompt,
  withTargets,
  onBranch,
  tellsFolders,
  withRunFolders,
  pastRuns,
  upcomingAutomations,
  executionsOf,
  templateForm,
  timeLeft,
  asksFullAccess,
  linkNote,
  movedBy,
  stepsProgress,
  atWork,
  placeAll,
  goingRuns,
  MAX_LINKS,
  stepsOf,
  toggleLink,
} from "./automations.ts";
import { neededPermission, permissionNote, TEMPLATES } from "./automationTemplates.ts";
import { fromCron, toCron } from "./schedule.ts";
import type { Automation } from "./types";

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

test("a new automation is a draft, and a saved one keeps its own status", () => {
  const form = newForm({ timezone: "UTC", projectId: "p", worktreeId: null, model: "sonnet", effort: "high", permission: "edit" });
  assert.equal(form.paused, true);
  const saved = { ...inputOf({ ...form, projectId: "p", paused: false }), id: "a" } as Automation;
  assert.equal(formOf(saved).paused, false);
});

test("a form typed before the status changed doesn't bring the old one back", () => {
  const base = newForm({ timezone: "UTC", projectId: "p", worktreeId: null, model: "sonnet", effort: "high", permission: "edit" });
  const typed = { ...base, prompt: "Typed" };
  for (const reuseThread of [false, true]) {
    const form = asSaved({ ...typed, reuseThread }, { ...base, paused: false });
    assert.equal(form.paused, false);
    assert.equal(form.prompt, "Typed");
  }
});

test("a state is what goes on now, else how the last run ended, whatever the status", () => {
  const state = (paused: boolean, ...statuses: string[]) =>
    automationState({ paused, projectId: "p", worktreeId: null, threadId: null, runs: statuses.map((status) => ({ status })) } as Automation);
  assert.equal(state(false), "scheduled");
  assert.equal(state(true), "scheduled");
  assert.equal(state(false, "completed", "stopped"), "scheduled");
  assert.equal(state(false, "running", "failed"), "running");
  assert.equal(state(true, "stopped"), "stopped");
  assert.equal(state(false, "skipped", "stopped"), "stopped");
  assert.equal(state(false, "failed"), "failed");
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

test("deleting says what goes with the automation", () => {
  assert.equal(deleteNotice(true, 3), "It stops, and its 3 threads are deleted.");
  assert.equal(deleteNotice(true, 1), "It stops, and its thread is deleted.");
  assert.equal(deleteNotice(false, 3), "Its 3 threads are deleted.");
  assert.equal(deleteNotice(false, 1), "Its thread is deleted.");
  assert.equal(deleteNotice(true, 0), "It stops.");
  assert.equal(deleteNotice(false, 0), "It won't run again.");
});

const at = (projectId: string, worktreeId: string | null = null, threadId: string | null = null) => ({ projectId, worktreeId, threadId });
/** An automation of the projects p and q, with its runs, newest first: "q failed". */
const twoFolders = (...runs: string[]) =>
  ({
    name: "Nightly",
    prompt: "",
    paused: false,
    ...at("p"),
    moreTargets: [at("q")],
    runs: runs.map((run, i) => {
      const [projectId, status] = run.split(" ");
      return { id: String(i), projectId, status };
    }),
  }) as unknown as Automation;

test("the folders are the first one and then the others, and a form may have none", () => {
  assert.deepEqual(targetsOf(twoFolders()), [at("p"), at("q")]);
  assert.deepEqual(targetsOf({ projectId: null, worktreeId: null, threadId: null }), []);
  assert.deepEqual(withTargets([at("p", "w", "t"), at("q")]), { projectId: "p", worktreeId: "w", threadId: "t", moreTargets: [at("q")] });
  assert.deepEqual(withTargets([]), { projectId: null, worktreeId: null, threadId: null, moreTargets: [] });
});

test("picking a folder adds or takes it, one a project, and the last one stays", () => {
  const both = [at("p", null, "t"), at("q")];
  assert.deepEqual(toggleTarget([], at("p")), [at("p")]);
  assert.deepEqual(toggleTarget([at("p")], at("p")), [at("p")]);
  assert.deepEqual(toggleTarget([at("p")], at("q")), [at("p"), at("q")]);
  assert.deepEqual(toggleTarget(both, at("p")), [at("q")]);
  assert.deepEqual(toggleTarget(both, at("p", "w")), [at("p", "w"), at("q")]);
});

test("a folder that is as saved again keeps the thread made there", () => {
  const form = newForm({ timezone: "UTC", projectId: "p", worktreeId: null, model: "sonnet", effort: "high", permission: "edit" });
  const base = { ...form, reuseThread: true, ...withTargets([at("p", null, "tp"), at("q", null, "tq")]) };
  const now = { ...base, ...withTargets([at("q"), at("p", "w")]) };
  assert.deepEqual(targetsOf(asSaved(now, base)), [at("q", null, "tq"), at("p", "w")]);
  assert.deepEqual(targetsOf(asSaved({ ...now, reuseThread: false }, base)), [at("q"), at("p", "w")]);
});

test("one folder's success doesn't hide another's failure", () => {
  assert.equal(lastOutcome(twoFolders("p completed", "q failed")), "failed");
  assert.equal(automationState(twoFolders("p completed", "q failed")), "failed");
  assert.equal(lastOutcome(twoFolders("p completed", "q stopped")), "stopped");
  assert.equal(lastOutcome(twoFolders("p stopped", "q failed")), "failed");
  assert.equal(lastOutcome(twoFolders("p completed", "q skipped", "q completed", "q failed")), "completed");
  assert.equal(lastOutcome(twoFolders("gone failed", "p completed")), "completed");
  assert.equal(automationState(twoFolders("p completed", "q running")), "running");
  assert.equal(executionsOf([twoFolders("p completed", "q failed")], "failed").length, 1);
});

test("a run saved without a folder was in the first one", () => {
  const run = { id: "r", status: "failed" } as Automation["runs"][number];
  assert.deepEqual(runFolder(twoFolders(), run), { projectId: "p", worktreeId: null });
  assert.deepEqual(runFolder(twoFolders(), { ...run, projectId: "q", worktreeId: "w" }), { projectId: "q", worktreeId: "w" });
});

test("it can be run while a folder of it is free", () => {
  assert.equal(hasIdleTarget(twoFolders("p running")), true);
  assert.equal(hasIdleTarget(twoFolders("p running", "q running")), false);
});

test("several places are the first and how many more", () => {
  assert.deepEqual(placesLabel(["tiny"]), { name: "tiny", more: "", all: "tiny" });
  assert.deepEqual(placesLabel(["tiny", "docs", "api / fix"]), { name: "tiny", more: "+2", all: "tiny, docs, api / fix" });
});

test("a run of an automation with several folders is told under its project too", () => {
  const several = twoFolders("q completed");
  const name = (id: string) => ({ p: "tiny", q: "docs" })[id];
  assert.equal(runTitle(several, several.runs[0], name), "Nightly · docs");
  assert.equal(runTitle({ ...several, moreTargets: [] }, several.runs[0], name), "Nightly");
});

test("a search finds any of its places", () => {
  const found = (query: string) => shownAutomations([twoFolders()], query, (folder) => (folder.projectId === "p" ? "tiny" : "docs")).length;
  assert.equal(found("docs"), 1);
  assert.equal(found("nightly tiny"), 1);
  assert.equal(found("other"), 0);
});

test("a new branch takes projects, with no thread kept", () => {
  const form = newForm({ timezone: "UTC", projectId: "p", worktreeId: "w", model: "sonnet", effort: "high", permission: "edit" });
  assert.equal(form.branch, "current");
  const several = { ...form, reuseThread: true, ...withTargets([at("p", "w", "tp"), at("q", null, "tq")]) };
  const changed = { ...several, ...onBranch(several, "new") };
  assert.equal(changed.branch, "new");
  assert.equal(changed.reuseThread, false);
  assert.deepEqual(targetsOf(changed), [at("p"), at("q")]);
  assert.equal({ ...changed, ...onBranch(changed, "current") }.branch, "current");
});

test("a run saved without a folder takes the one Rust stamped on it, and keeps its state", () => {
  const known = [{ id: "a", status: "completed" }, { id: "b", status: "running" }] as Automation["runs"];
  const returned = [{ id: "a", status: "running", projectId: "p" }] as Automation["runs"];
  assert.deepEqual(withRunFolders(known, returned), [
    { id: "a", status: "completed", projectId: "p" },
    { id: "b", status: "running" },
  ]);
});

test("runs are told where they were once any of them was somewhere else", () => {
  assert.equal(tellsFolders(twoFolders()), true);
  const one = { projectId: "p", worktreeId: null, threadId: null, runs: [{ id: "a", projectId: "p" }, { id: "b" }] } as unknown as Automation;
  assert.equal(tellsFolders(one), false);
  assert.equal(tellsFolders({ ...one, projectId: "q" }), true);
});

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_000 * DAY;
const due = (id: string, nextRunAt: number | null, more: Partial<Automation> = {}) =>
  ({ id, nextRunAt, paused: false, runs: [], ...more }) as unknown as Automation;

test("upcoming are those due within the window, soonest first", () => {
  const list = [due("month", NOW + 20 * DAY), due("week", NOW + 3 * DAY), due("day", NOW + DAY), due("far", NOW + 31 * DAY)];
  const ids = (window: "day" | "week" | "month") => upcomingAutomations(list, window, NOW).map((a) => a.id);
  assert.deepEqual(ids("day"), ["day"]);
  assert.deepEqual(ids("week"), ["day", "week"]);
  assert.deepEqual(ids("month"), ["day", "week", "month"]);
});

test("a draft, one running or with no next run is not upcoming, and one just due still is", () => {
  const list = [
    due("draft", NOW + 1, { paused: true }),
    due("running", NOW + 1, { runs: [{ status: "running" }] as Automation["runs"] }),
    due("never", null),
    due("late", NOW - 1000),
  ];
  assert.deepEqual(upcomingAutomations(list, "day", NOW).map((a) => a.id), ["late"]);
});

test("history is every run that went to an end, newest first", () => {
  const run = (id: string, status: string, startedAt: number) => ({ id, status, startedAt });
  const list = [
    due("a", null, { runs: [run("a3", "running", 9), run("a2", "missed", 8), run("a1", "completed", 2)] as Automation["runs"] }),
    due("b", null, { paused: true, runs: [run("b3", "skipped", 7), run("b2", "failed", 5), run("b1", "stopped", 1)] as Automation["runs"] }),
  ];
  assert.deepEqual(
    pastRuns(list).map(({ automation, run }) => `${automation.id}:${run.id}`),
    ["b:b2", "a:a1", "b:b1"],
  );
});

test("executions are those running or failed last, never a draft that did neither", () => {
  const list = [
    { id: "going", paused: true, runs: [{ status: "running" }] },
    { id: "draft", paused: true, runs: [] },
    { id: "failed", runs: [{ status: "failed" }] },
    { id: "done", runs: [{ status: "completed" }] },
    { id: "stopped", runs: [{ status: "stopped" }] },
    { id: "new", runs: [] },
  ].map((a) => ({ paused: false, projectId: "p", worktreeId: null, threadId: null, ...a }) as unknown as Automation);
  const shown = (filter?: "all" | "running" | "failed") => executionsOf(list, filter).map((a) => a.id);
  assert.deepEqual(shown(), ["going", "failed"]);
  assert.deepEqual(shown("running"), ["going"]);
  assert.deepEqual(shown("failed"), ["failed"]);
});

const blank = newForm({ timezone: "UTC", projectId: "p", worktreeId: null, model: "sonnet", effort: "high", permission: "edit" });
const template = (id: string) => TEMPLATES.find((t) => t.id === id)!;

test("a template's form has what the template says, where and with what a new one would run", () => {
  const picked = template("fixTests");
  const form = templateForm(blank, picked, true);
  assert.equal(form.name, picked.name);
  assert.equal(form.prompt, picked.prompt);
  assert.equal(form.paused, true);
  assert.equal(toCron(form.schedule), picked.cron);
  assert.equal(form.projectId, "p");
  assert.equal(form.model, "sonnet");
});

test("a template's form has the permission it needs, Full access only once allowed", () => {
  assert.equal(templateForm(blank, template("fixTests"), true).permission, "full");
  assert.equal(templateForm(blank, template("fixTests"), false).permission, "edit");
  // What reads git's history needs more than Edit with Claude, and nothing gets more than it needs.
  assert.equal(templateForm({ ...blank, permission: "full" }, template("reviewCommits"), true).permission, "editShell");
});

test("a row says how long until its next run, or why there is none", () => {
  const of = (a: Partial<Automation>) => timeLeft({ paused: false, nextRunAt: 3 * 3_600_000, runs: [], ...a } as unknown as Automation, 0);
  assert.equal(of({}), "in 3h");
  assert.equal(of({ paused: true, nextRunAt: null }), "Draft");
  assert.equal(of({ nextRunAt: null }), "Not scheduled");
  assert.equal(of({ paused: true, runs: [{ status: "running" }] as Automation["runs"] }), "Running");
});

const linked = (id: string, over: Partial<Automation> = {}): Automation =>
  ({ id, model: "sonnet", permission: "edit", runs: [], ...over }) as Automation;

test("a step says why it starts afresh, else that its own links don't run", () => {
  const [head, other] = [linked("head"), linked("other", { model: "openai:gpt" })];
  const chain = linked("chain", { links: ["head"] });
  const dead = linked("dead", { links: ["gone"] });
  const list = [head, other, chain, dead];
  assert.equal(linkNote(other, head, list), "Another provider: it starts without the conversation so far");
  assert.equal(linkNote({ ...other, links: ["head"] }, head, list), "Another provider: it starts without the conversation so far");
  assert.equal(linkNote(chain, head, list), "Its own links don't run here");
  assert.equal(linkNote(dead, head, list), null);
});

test("saving asks only for a newly picked step with Full access", () => {
  const full = linked("full", { permission: "full" });
  assert.equal(asksFullAccess([], [full]), true);
  assert.equal(asksFullAccess(["full"], [full]), false);
  assert.equal(asksFullAccess([], [linked("edit")]), false);
});

test("a step moves by one and stays inside the list", () => {
  assert.deepEqual(movedBy(["a", "b", "c"], "b", -1), ["b", "a", "c"]);
  assert.deepEqual(movedBy(["a", "b", "c"], "b", 1), ["a", "c", "b"]);
  assert.deepEqual(movedBy(["a", "b"], "a", -1), ["a", "b"]);
  assert.deepEqual(movedBy(["a", "b"], "b", 1), ["a", "b"]);
});

const ranAs = (id: string, status: string, workflowRunId?: string, startedAt = 1) =>
  ({ id, status, startedAt, projectId: "p", workflowRunId }) as Automation["runs"][number];

test("a head is at work in the folder where a step of it runs", () => {
  const head = { ...twoFolders("p completed"), links: ["a"] };
  const step = linked("a", { runs: [ranAs("s", "running", "0"), ranAs("other", "running", "not its own")] });
  const going = goingRuns(head, [head, step]);
  assert.deepEqual(going.map((run) => run.id), ["s"]);
  assert.equal(hasIdleTarget(head, going), true);
  assert.equal(hasIdleTarget({ ...head, moreTargets: [] }, going), false);
});

test("a workflow that failed midway leaves the rest unreached", () => {
  const head = linked("head", {
    links: ["a", "b", "c"],
    // The newest one is from when it ran as another's step: not a firing of its own.
    runs: [ranAs("as step", "stopped", "x", 9), ranAs("r", "completed", undefined, 5)],
  });
  const list = [
    head,
    linked("a", { runs: [ranAs("a1", "completed", "r")] }),
    linked("b", { runs: [ranAs("b1", "failed", "r")] }),
    linked("c", { runs: [ranAs("c0", "completed", "an older firing")] }),
  ];
  const steps = stepsProgress(head, list);
  assert.deepEqual(steps.map((step) => step.state), ["completed", "failed", null]);
  assert.deepEqual(steps.map((step) => step.run?.id), ["a1", "b1", undefined]);
});

test("a deleted step is left out", () => {
  const [a, b] = [linked("a"), linked("b")];
  const head = linked("head", { links: ["b", "gone", "a"] });
  assert.deepEqual(stepsOf(head, [head, a, b]), [b, a]);
});

test("a step's failure in a folder that isn't its own is its last outcome until it runs again", () => {
  const failed = ranAs("s", "failed", "r");
  const step = linked("a", { projectId: "q", runs: [failed] });
  assert.equal(lastOutcome(step), "failed");
  assert.equal(lastOutcome({ ...step, runs: [{ ...ranAs("later", "completed"), projectId: "q" }, failed] }), "completed");
});

test("an older firing still going is not hidden by a newer one that skipped its folder", () => {
  const head = linked("head", {
    links: ["a"],
    runs: [ranAs("new", "completed", undefined, 9), ranAs("old", "completed", undefined, 5)],
  });
  const step = linked("a", { runs: [ranAs("s2", "completed", "new", 10), ranAs("s1", "running", "old", 6)] });
  const [progress] = stepsProgress(head, [head, step]);
  assert.equal(progress.state, "running");
  assert.equal(progress.run?.id, "s1");
});

test("a head whose step runs is at work, and not upcoming", () => {
  const head = linked("head", { links: ["a"], paused: false, nextRunAt: 1, runs: [ranAs("r", "completed")] });
  const step = linked("a", { paused: true, runs: [ranAs("s", "running", "r")] });
  const list = [head, step];
  const going = goingRuns(head, list);
  assert.equal(automationState(head, going), "running");
  assert.equal(timeLeft(head, 0, going), "Running");
  assert.deepEqual(upcomingAutomations(list, "day", 0), []);
});

test("a step running counts for its head, which is listed for it", () => {
  const ids = (list: Automation[], filter?: "running" | "failed") => executionsOf(list, filter).map((a) => a.id);
  const head = linked("head", { ...at("p"), links: ["a", "b"], runs: [ranAs("r", "completed")] });
  const a = linked("a", { ...at("p"), runs: [ranAs("a2", "running", "r"), ranAs("a1", "failed", "older")] });
  const b = linked("b", { ...at("p"), runs: [ranAs("b1", "failed", "older")] });
  const list = [head, a, b];
  assert.deepEqual([...atWork(list)], ["head"]);
  assert.deepEqual(ids(list), ["head", "b"]);
  assert.deepEqual(ids(list, "running"), ["head"]);
  assert.deepEqual(ids(list, "failed"), ["b"]);
  // Its head was deleted: it is listed itself.
  assert.deepEqual(ids([a], "running"), ["a"]);
});

/** One with a place of its own, in the project `projectId`. */
const placedIn = (id: string, projectId: string, over: Partial<Automation> = {}) =>
  linked(id, { ...at(projectId), branch: "current", reuseThread: false, ...over });

test("a linked one is where the first of its workflow runs, and keeps its own place", () => {
  const head = placedIn("head", "p", { ...withTargets([at("p", null, "t"), at("q", "w")]), projectId: "p", links: ["a"] });
  const middle = placedIn("a", "own", { links: ["b"] });
  const old = { id: "r", status: "failed" } as Automation["runs"][number];
  const last = placedIn("b", "own", { worktreeId: "mine", threadId: "kept", reuseThread: true, runs: [old] });
  const alone = placedIn("alone", "own");
  const list = placeAll([head, middle, last, alone]);

  assert.equal(list[0], head);
  assert.equal(list[3], alone);
  for (const a of [list[1], list[2]]) assert.deepEqual(targetsOf(a), [at("p"), at("q", "w")]);
  assert.equal(list[2].reuseThread, false);
  assert.deepEqual(runFolder(list[2], list[2].runs[0]), { projectId: "own", worktreeId: "mine" });
  const own = { projectId: "own", worktreeId: "mine", threadId: "kept", moreTargets: [], branch: "current", reuseThread: true };
  assert.deepEqual(list[2].own, own);
  assert.deepEqual(placeAll(list), list);
});

test("a linked one's form has its own place, and it is back there once unlinked", () => {
  const head = placedIn("head", "p", { links: ["a"], branch: "new" });
  const step = placedIn("a", "own", { cron: "0 9 * * *", threadId: "kept", reuseThread: true });
  const [, placed] = placeAll([head, step]);
  assert.equal(placed.branch, "new");
  const { projectId, threadId, branch, reuseThread } = formOf(placed);
  assert.deepEqual({ projectId, threadId, branch, reuseThread }, { projectId: "own", threadId: "kept", branch: "current", reuseThread: true });

  const [, back] = placeAll([{ ...head, links: [] }, placed]);
  assert.equal(back.own, undefined);
  assert.deepEqual(targetsOf(back), [at("own", null, "kept")]);
  assert.equal(back.reuseThread, true);
});

test("linking one that failed doesn't hide its failure", () => {
  const failed = { ...placedIn("a", "own").runs[0], id: "r", status: "failed" as const, startedAt: 1, endedAt: 2, projectId: "own" };
  const [, step] = placeAll([placedIn("head", "p", { links: ["a"] }), placedIn("a", "own", { runs: [failed] })]);
  assert.equal(lastOutcome(step), "failed");
});

test("a link is picked last, taken back, and refused once there are as many as fit", () => {
  assert.deepEqual(toggleLink(["a"], "b"), ["a", "b"]);
  assert.deepEqual(toggleLink(["a", "b", "c"], "a"), ["b", "c"]);
  const full = Array.from({ length: MAX_LINKS }, (_, i) => `${i}`);
  assert.equal(toggleLink(full, "more"), full);
  assert.equal(toggleLink(full, "0").length, MAX_LINKS - 1);
});

test("a new form's links are sent, and a saved one's form says none", () => {
  assert.deepEqual(blank.links, []);
  assert.deepEqual(inputOf({ ...blank, projectId: "p", links: ["a", "b"] }).links, ["a", "b"]);
  const head = placedIn("head", "p", { cron: "0 9 * * *", links: ["a"] });
  assert.deepEqual(formOf(head), formOf({ ...head, links: [] }));
});

test("those linked in a circle stay in their own place", () => {
  const list = [placedIn("a", "p", { links: ["b", "c"] }), placedIn("b", "q", { links: ["a"] }), placedIn("c", "own")];
  assert.deepEqual(placeAll(list), list);
});
