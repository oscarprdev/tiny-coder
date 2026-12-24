import { test } from "node:test";
import assert from "node:assert/strict";
import { pullLabel, pullLinks, runActions, runRoot, runTurn } from "./runReport.ts";
import type { Message, MessageRole, Project, ToolStep, Worktree } from "./types";

const message = (id: string, role: MessageRole, createdAt: number, more: Partial<Message> = {}) =>
  ({ id, role, text: id, createdAt, ...more }) as Message;

const step = (id: string, kind: ToolStep["kind"], more: Partial<ToolStep> = {}) =>
  message(id, "step", 0, { text: "", step: { id, kind, name: kind, target: id, isError: false, output: "", ...more } });

const ids = (turn: ReturnType<typeof runTurn>) => turn && [turn.prompt.id, ...turn.reply.map((m) => m.id)];

test("a run's turn is the first message sent while it ran and what answered it", () => {
  const thread = [
    message("old", "user", 50),
    message("old-reply", "assistant", 60),
    message("switched", "model", 111),
    message("ask", "user", 110),
    message("read", "step", 120),
    message("answer", "assistant", 130),
    message("note", "activity", 131),
    message("later", "user", 500),
    message("later-reply", "assistant", 510),
  ];
  assert.deepEqual(ids(runTurn(thread, { startedAt: 100, endedAt: 140 })), ["ask", "read", "answer", "note"]);
});

test("a message queued before the run was marked ended stays out of its turn", () => {
  const thread = [
    message("ask", "user", 100),
    message("answer", "assistant", 130),
    message("queued", "user", 135),
    message("queued-reply", "assistant", 138),
  ];
  assert.deepEqual(ids(runTurn(thread, { startedAt: 100, endedAt: 140 })), ["ask", "answer"]);
});

test("parallel runs are neither the prompt nor part of the turn", () => {
  const thread = [
    message("aside", "user", 105, { run: "x" }),
    message("ask", "user", 110),
    message("answer", "assistant", 130),
    message("aside-2", "user", 131, { run: "y" }),
    message("aside-reply", "assistant", 132, { run: "y" }),
    message("note", "activity", 133),
  ];
  assert.deepEqual(ids(runTurn(thread, { startedAt: 100, endedAt: 140 })), ["ask", "answer", "note"]);
});

test("a divider ends the turn, and so does what was saved after the run", () => {
  const thread = [message("ask", "user", 110), message("answer", "assistant", 130)];
  const summary = [...thread, message("summarized", "summary", 135), message("oops", "activity", 136)];
  assert.deepEqual(ids(runTurn(summary, { startedAt: 100, endedAt: 140 })), ["ask", "answer"]);
  const after = [...thread, message("error", "activity", 900)];
  assert.deepEqual(ids(runTurn(after, { startedAt: 100, endedAt: 140 })), ["ask", "answer"]);
});

test("a thread without the run's message has no turn", () => {
  assert.equal(runTurn([], { startedAt: 100, endedAt: 140 }), null);
  assert.equal(runTurn([message("before", "user", 50), message("after", "user", 200)], { startedAt: 100, endedAt: 140 }), null);
});

test("changes group by file, seen from the run's folder, and leave failed edits out", () => {
  const { files } = runActions(
    [
      step("1", "edit", { target: "/repo/src/a.ts", oldText: "a", newText: "b" }),
      step("2", "write", { target: "/repo/b.ts", newText: "new" }),
      step("3", "edit", { target: "src/a.ts", oldText: "b", newText: "c" }),
      step("4", "edit", { target: "/repo/c.ts", isError: true }),
      step("5", "read", { target: "/repo/d.ts" }),
      step("6", "edit", { target: "/elsewhere/e.ts" }),
    ],
    "/repo",
  );
  assert.deepEqual(
    files.map((f) => [f.path, f.edits.map((e) => e.id)]),
    [
      ["src/a.ts", ["1", "3"]],
      ["b.ts", ["2"]],
      ["/elsewhere/e.ts", ["6"]],
    ],
  );
});

test("what sub-agents changed and ran counts, in order, what they said doesn't", () => {
  const { files, commands } = runActions(
    [
      step("agent", "agent"),
      step("say", "other", { parentId: "agent", text: "Looking" }),
      step("inner-edit", "edit", { parentId: "agent", target: "x.ts" }),
      step("inner-run", "run", { parentId: "agent", target: "git commit" }),
      step("outer-run", "run", { target: "git push", isError: true }),
    ],
    null,
  );
  assert.deepEqual(files.map((f) => f.path), ["x.ts"]);
  assert.deepEqual(commands.map((c) => c.step.id), ["inner-run", "outer-run"]);
});

test("pull and merge requests are found in what the agent said and in what opening or pushing printed", () => {
  const run = (id: string, target: string, output: string) => step(id, "run", { target, output });
  const links = pullLinks([
    run("a", "git push -u origin feat", "remote: https://github.com/o/r/pull/new/feat\nhttps://github.com/o/r/pull/12\n"),
    run("b", "cd app && glab mr create --fill", "https://gitlab.example.com:8443/group/sub/app/-/merge_requests/7."),
    step("c", "agent", { output: "Opened https://github.com/o/r/pull/13/files" }),
    step("d", "other", { text: "Pushed to https://github.com/o/r/pull/14" }),
    run("e", "git -C app --no-pager push", "https://github.com/o/r/pull/15"),
    run("f", "gh pr create --draft", "https://github.com/o/r/pull/16"),
    message("g", "assistant", 0, { text: "See [the PR](https://github.com/o/r/pull/12) and (https://gitlab.com/g/p/-/merge_requests/3)." }),
  ]);
  assert.deepEqual(links, [
    "https://github.com/o/r/pull/12",
    "https://gitlab.example.com:8443/group/sub/app/-/merge_requests/7",
    "https://github.com/o/r/pull/13",
    "https://github.com/o/r/pull/14",
    "https://github.com/o/r/pull/15",
    "https://github.com/o/r/pull/16",
    "https://gitlab.com/g/p/-/merge_requests/3",
  ]);
});

test("what was only read, searched or listed is not the run's", () => {
  const url = "https://github.com/o/r/pull/99";
  const listing = (id: string, target: string) => step(id, "run", { target, output: url });
  const links = pullLinks([
    listing("a", "gh pr list"),
    listing("b", `gh pr view ${url}`),
    listing("c", "git log --oneline"),
    listing("d", "git log --grep push"),
    listing("e", "glab mr list"),
    step("f", "read", { output: url }),
    step("g", "search", { output: url }),
    step("h", "web", { output: url }),
    message("i", "user", 0, { text: url }),
    message("j", "activity", 0, { text: url }),
  ]);
  assert.deepEqual(links, []);
});

test("a deleted file is among the changes, until it is written again", () => {
  const remove = (id: string, target: string, more: Partial<ToolStep> = {}) => step(id, "other", { name: "Delete", target, ...more });
  const { files } = runActions(
    [
      remove("1", "/repo/gone.ts"),
      step("2", "edit", { target: "/repo/edited.ts" }),
      remove("3", "edited.ts"),
      remove("4", "back.ts"),
      step("5", "write", { target: "back.ts", newText: "again" }),
      remove("6", "kept.ts", { isError: true }),
      step("7", "other", { name: "List", target: "src" }),
    ],
    "/repo",
  );
  assert.deepEqual(
    files.map((f) => [f.path, f.deleted, f.edits.length]),
    [
      ["gone.ts", true, 0],
      ["edited.ts", true, 1],
      ["back.ts", false, 1],
    ],
  );
});

test("a run's folder is where its thread is, such as the worktree made for it", () => {
  const projects = [{ id: "p", path: "/code/app" }] as Project[];
  const worktrees = [{ id: "w", path: "/trees/app/feat-1" }, { id: "picked", path: "/trees/app/picked" }] as Worktree[];
  const root = (threadWorktree: string | null, worktreeId: string | null = null) =>
    runRoot(threadWorktree, { projectId: "p", worktreeId }, projects, worktrees);
  assert.equal(root("w"), "/trees/app/feat-1");
  assert.equal(root(null), "/code/app");
  assert.equal(root(null, "picked"), "/trees/app/picked");
  assert.equal(root("removed"), null);
});

test("a link is labelled by its repository and number, as its forge writes it", () => {
  assert.equal(pullLabel("https://github.com/o/r/pull/12"), "https://github.com/o/r/pull/12");
  assert.equal(pullLabel("https://gitlab.com/group/sub/app/-/merge_requests/7"), "group/sub/app!7");
});
