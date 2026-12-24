import { test } from "node:test";
import assert from "node:assert/strict";
import { afterAnswer, asksFull, authorCaption, newBotProject, requestText, treeThreads, withAbility, withoutProject } from "./bots.ts";
import type { Bot, BotInput, ThreadSummary } from "./types.ts";

test("turning automations off takes schedule with it", () => {
  assert.deepEqual(withAbility(["threads", "automations", "schedule"], "automations", false), ["threads"]);
});

test("turning schedule on takes automations with it", () => {
  assert.deepEqual(withAbility(["threads"], "schedule", true), ["threads", "automations", "schedule"]);
});

test("a removed project takes the bot's policy and requests about it", () => {
  const bot = {
    projects: [newBotProject("p"), newBotProject("q")],
    requests: [
      { id: "1", access: { kind: "ability", projectId: "p", ability: "schedule" } },
      { id: "2", access: { kind: "project", projectId: "q" } },
      { id: "3", access: { kind: "server", serverId: "linear" } },
    ],
  } as Bot;
  const left = withoutProject(bot, "p");
  assert.deepEqual(left.projects.map((p) => p.projectId), ["q"]);
  assert.deepEqual(left.requests.map((r) => r.id), ["2", "3"]);
});

test("abilities stay in the order the form lists them", () => {
  assert.deepEqual(withAbility(["threads", "fixConflicts"], "worktrees", true), ["worktrees", "threads", "fixConflicts"]);
});

test("a project added to a bot allows no merging, scheduling nor fixing conflicts", () => {
  const { can } = newBotProject("p");
  for (const ability of ["mergePullRequests", "schedule", "fixConflicts"] as const) {
    assert.ok(!can.includes(ability), ability);
  }
});

const names = { project: "app", server: "Linear", forge: { noun: "merge request", title: "Merge request" } };

test("a request is said in the words of its project's forge", () => {
  assert.equal(requestText({ kind: "project", projectId: "p" }, names), "Access to app");
  assert.equal(requestText({ kind: "ability", projectId: "p", ability: "openPullRequests" }, names), "Open merge requests in app");
  assert.equal(requestText({ kind: "permission", projectId: "p", permission: "full" }, names), "Full access in app");
  assert.equal(requestText({ kind: "server", serverId: "linear" }, names), "Linear MCP server");
});

test("Full access is what a Full level and the abilities that run with it mean", () => {
  assert.ok(asksFull({ kind: "permission", projectId: "p", permission: "full" }));
  assert.ok(asksFull({ kind: "ability", projectId: "p", ability: "fixConflicts" }));
  assert.ok(!asksFull({ kind: "permission", projectId: "p", permission: "editShell" }));
  assert.ok(!asksFull({ kind: "ability", projectId: "p", ability: "threads" }));
});

test("what an answer gave joins a form being typed, which keeps what was typed", () => {
  const policy = { projectId: "p", permission: "edit", can: ["threads"] } as const;
  const before: BotInput = { name: "Bot", instructions: "", model: "sonnet", effort: "high", projects: [{ ...policy, can: [...policy.can] }], servers: [] };
  const after: BotInput = {
    ...before,
    projects: [{ projectId: "p", permission: "full", can: ["threads", "schedule"] }, newBotProject("q")],
    servers: ["linear"],
  };
  const draft: BotInput = { ...before, instructions: "typed", projects: [{ projectId: "p", permission: "edit", can: ["worktrees"] }] };

  assert.deepEqual(afterAnswer(draft, before, after), {
    ...draft,
    projects: [{ projectId: "p", permission: "full", can: ["worktrees", "automations", "schedule"] }, newBotProject("q")],
    servers: ["linear"],
  });
});

test("bots' chats and the orchestrator's stay out of the tree, the threads they start stay", () => {
  const thread = (id: string, projectId: string, botId: string | null) => ({ id, projectId, botId }) as ThreadSummary;
  const threads = [thread("chat", "p", "b"), thread("started", "p", "b"), thread("own", "p", null), thread("boss", "", "orchestrator")];
  const bots = [{ id: "b", threadId: "chat" }] as Bot[];

  assert.deepEqual(treeThreads(threads, bots).map((t) => t.id), ["started", "own"]);
  // Before the bots are read, only the orchestrator's is known to be a chat.
  assert.deepEqual(treeThreads(threads, null).map((t) => t.id), ["chat", "started", "own"]);
});

test("a bot's own chat calls what it wrote there the end of a thread of its", () => {
  assert.equal(authorCaption("b", "b", "Ada"), "From a thread it started");
  assert.equal(authorCaption("b", "orchestrator", "Ada"), "From Ada");
  assert.equal(authorCaption("orchestrator", "b", "Orchestrator"), "From Orchestrator");
  // A thread it started is no chat of its.
  assert.equal(authorCaption("b", null, "Ada"), "From Ada");
});
