import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeSaved, replaceInPlace } from "./threadMessages.ts";
import type { Message } from "./types.ts";

const message = (id: string, run?: string) => ({ id, ...(run && { run }) }) as Message;
const ids = (messages: Message[] | null) => messages?.map((m) => m.id);

test("a turn's reply goes under its own message", () => {
  const shown = [message("old"), message("pending-model"), message("pending"), message("side", "r")];
  const saved = [message("model"), message("ask"), message("answer")];
  assert.deepEqual(ids(replaceInPlace(shown, (m) => m.id.startsWith("pending"), saved)), ["old", "model", "ask", "answer", "side"]);
  assert.equal(replaceInPlace(shown, (m) => m.id === "gone", saved), null);
});

test("reading again keeps the runs that are ahead of what was saved", () => {
  // Not saved yet.
  assert.deepEqual(ids(mergeSaved([message("a")], [message("a"), message("pending", "r")])), ["a", "pending"]);
  // Ended after the read.
  const ended = [message("a"), message("ask", "r"), message("answer", "r"), message("b")];
  assert.deepEqual(ids(mergeSaved([message("a"), message("ask", "r"), message("b")], ended)), ["a", "ask", "answer", "b"]);
  // Saved since: its copy goes.
  assert.deepEqual(ids(mergeSaved([message("ask", "r")], [message("pending", "r")])), ["ask"]);
});
