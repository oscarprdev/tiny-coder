import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutChat, requestLine, type ChatRow } from "./chatLayout.ts";
import { groupTurns } from "./turns.ts";
import type { Message } from "./types.ts";

const message = (id: string, role: Message["role"], run?: string, createdAt = 0) =>
  ({ id, role, text: id, createdAt, references: [], attachments: [], ...(run && { run }) }) as Message;
/** A message of the user's. With `run`, it was run in parallel under that id. */
const ask = (id: string, run?: string) => message(id, "user", run);
/** A reply that ended at `end`. */
const reply = (id: string, end: number, run?: string) => message(id, "assistant", run, end);

const layout = (messages: Message[], runs: string[] = []) => layoutChat(groupTurns(messages), runs);
/** "A", "rA", "live B", and "rA > A" for an answer shown away from its message. */
const shown = (rows: ChatRow[]) =>
  rows.map((row) => {
    if (row.kind === "message") return row.message.id;
    const name = row.kind === "turn" ? row.item.id : `live ${row.run}`;
    return row.answers ? `${name} > ${row.answers.id}` : name;
  });

const A = ask("A");
const rA = reply("rA", 10);

test("a run at work under its message at the end stays there", () => {
  assert.deepEqual(shown(layout([A, rA, ask("B", "B")], ["B"])), ["A", "rA", "B", "live B"]);
});

test("a run that ends while the thread's turn goes on stays under its message", () => {
  assert.deepEqual(shown(layout([A, ask("B", "B"), reply("rB", 5, "B")])), ["A", "B", "rB"]);
});

test("a reply that ends after a run's shows after it", () => {
  const messages = [A, reply("rA", 20), ask("B", "B"), reply("rB", 10, "B")];
  assert.deepEqual(shown(layout(messages)), ["A", "B", "rB", "rA > A"]);
});

test("a run at work goes below what was answered meanwhile", () => {
  const messages = [A, rA, ask("B", "B"), ask("C", "C"), reply("rC", 20, "C")];
  assert.deepEqual(shown(layout(messages, ["B"])), ["A", "rA", "B", "C", "rC", "live B > B"]);
  const own = [A, rA, ask("B", "B"), ask("C"), reply("rC", 20)];
  assert.deepEqual(shown(layout(own, ["B"])), ["A", "rA", "B", "C", "rC", "live B > B"]);
});

test("a run that ends last shows last", () => {
  const messages = [A, rA, ask("B", "B"), reply("rB", 30, "B"), ask("C"), reply("rC", 20)];
  assert.deepEqual(shown(layout(messages)), ["A", "rA", "B", "C", "rC", "rB > B"]);
});

test("runs at work together stay each under its message", () => {
  const messages = [A, rA, ask("B", "B"), ask("C", "C")];
  assert.deepEqual(shown(layout(messages, ["B", "C"])), ["A", "rA", "B", "live B", "C", "live C"]);
});

test("a run at work stays above the message the thread's turn is on", () => {
  const messages = [A, rA, ask("B", "B"), ask("C"), reply("rC", 20), ask("D")];
  assert.deepEqual(shown(layout(messages, ["B"])), ["A", "rA", "B", "C", "rC", "live B > B", "D"]);
});

test("a summary of the thread takes its place among what ended", () => {
  const thread = [A, rA, ask("B", "B")];
  const summary = message("summary", "summary", undefined, 20);
  // Still at work once the thread was summarized: the end of the chat must not look done.
  assert.deepEqual(shown(layout([...thread, summary], ["B"])), ["A", "rA", "B", "summary", "live B > B"]);
  const after = [...thread, reply("rB", 30, "B"), summary];
  assert.deepEqual(shown(layout(after)), ["A", "rA", "B", "summary", "rB > B"]);
  const before = [...thread, reply("rB", 15, "B"), summary];
  assert.deepEqual(shown(layout(before)), ["A", "rA", "B", "rB", "summary"]);
});

test("replies of the thread's own agent keep their order whatever the clock said", () => {
  const messages = [A, reply("rA", 30), ask("B"), reply("rB", 20), ask("C"), reply("rC", 10)];
  assert.deepEqual(shown(layout(messages)), ["A", "rA", "B", "rB", "C", "rC"]);
  // Also next to a run: only the run moves.
  const mixed = [A, reply("rA", 30), ask("B", "B"), reply("rB", 40, "B"), ask("C"), reply("rC", 20)];
  assert.deepEqual(shown(layout(mixed)), ["A", "rA", "B", "C", "rC", "rB > B"]);
});

test("turns are the same objects as grouped, so they are not drawn again", () => {
  const items = groupTurns([A, rA]);
  const row = layoutChat(items, [])[1];
  assert.equal(row?.kind === "turn" && row.item, items[1]);
});

test("a request is named by its first line with something in it", () => {
  assert.equal(requestLine({ ...A, text: "\n  Fix the build  \nplease" }), "Fix the build");
  assert.equal(requestLine({ ...A, text: "" }), "your message");
});
