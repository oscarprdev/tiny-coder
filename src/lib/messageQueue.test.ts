import assert from "node:assert/strict";
import { test } from "node:test";
import {
  hold,
  holdAll,
  markSending,
  MAX_ATTACHMENTS,
  MAX_REFERENCES,
  mergeDraft,
  putBack,
  stillQueued,
  whenOver,
  type Draft,
  type TurnOver,
} from "./messageQueue.ts";

const item = (id: string, marks: { sending?: boolean; held?: boolean } = {}) => ({ id, sending: false, held: false, ...marks });
const over = (marks: Partial<TurnOver> = {}): TurnOver => ({ completed: true, stopped: false, taken: false, ...marks });

test("the first message goes when the agent ends the turn by itself", () => {
  const queue = [item("a"), item("b")];
  assert.deepEqual(whenOver(queue, over()), { queue, next: item("a") });
  assert.equal(whenOver([], over()).next, null);
});

test("a failed turn holds what is queued, and a later one that ends well does not send it", () => {
  const failed = whenOver([item("a"), item("b")], over({ completed: false }));
  assert.deepEqual(failed, { queue: [item("a", { held: true }), item("b", { held: true })], next: null });
  assert.equal(whenOver(failed.queue, over()).next, null);
  // One queued since goes as usual, past the held ones.
  assert.equal(whenOver([...failed.queue, item("c")], over()).next?.id, "c");
});

test("Stop holds what was queued then, not what is sent after it", () => {
  const stopped = [...hold([item("a")]), item("b")];
  for (const completed of [true, false]) {
    assert.equal(whenOver(stopped, over({ completed, stopped: true })).next?.id, "b");
  }
  assert.equal(whenOver(hold([item("a")]), over({ completed: false, stopped: true })).next, null);
});

test("Send now stops the turn without holding the others", () => {
  const queue = markSending([item("a"), item("b"), item("c")], "b")!;
  const ended = whenOver(queue, over({ completed: false, taken: true }));
  assert.deepEqual(ended, { queue, next: null });
  // It went; its own turn ends by itself.
  const left = ended.queue.filter((m) => m.id !== "b");
  assert.equal(whenOver(left, over()).next?.id, "a");
});

test("only one message is on its way at a time", () => {
  const queue = markSending([item("a"), item("b", { held: true })], "b");
  assert.deepEqual(queue, [item("a"), item("b", { sending: true, held: true })]);
  assert.equal(markSending(queue!, "a"), null);
  assert.equal(markSending([item("a")], "gone"), null);
});

test("Stop lets the message on its way go; cleaning or removing the thread does not", () => {
  const queue = [item("a", { sending: true })];
  assert.equal(hold(queue)[0]!.sending, true);
  assert.deepEqual(holdAll(queue), [item("a", { held: true })]);
});

test("a message that was not saved is first again, and held", () => {
  const back = item("a", { held: true });
  assert.deepEqual(putBack([item("b")], item("a", { sending: true })), [back, item("b")]);
  assert.deepEqual(putBack([item("b"), item("a")], item("a")), [back, item("b")]);
});

test("a message on its way is not sent again when the turn ends", () => {
  const queue = [item("a", { sending: true }), item("b")];
  assert.equal(whenOver(queue, over()).next?.id, "b");
  assert.equal(whenOver([item("a", { sending: true })], over()).next, null);
});

test("only a queued message that is not on its way can be taken back or removed", () => {
  const queue = [item("a", { sending: true }), item("b", { held: true })];
  assert.equal(stillQueued(queue, "b"), queue[1]);
  assert.equal(stillQueued(queue, "a"), null);
  assert.equal(stillQueued(queue, "gone"), null);
});

const draft = (marks: Partial<Draft> = {}): Draft => ({ text: "", attachments: [], references: [], comments: [], ...marks });
const file = (id: string) => ({ id, name: `${id}.txt`, size: 1 });
const code = (id: string, startLine = 1) => ({ id, path: "a.ts", startLine, endLine: startLine, removed: false, code: id });
const comment = (commentId: string, body = "") => ({
  number: 1,
  commentId,
  author: "ana",
  path: null,
  line: null,
  branch: "main",
  outdated: false,
  removed: false,
  diff: "",
  messages: [{ author: "ana", body }],
});
const many = <T>(count: number, make: (i: number) => T) => Array.from({ length: count }, (_, i) => make(i));

test("a message taken back into an empty composer is as it was", () => {
  const message = draft({ text: "go", attachments: [file("f")], references: [code("r")], comments: [comment("c")] });
  assert.deepEqual(mergeDraft(message, draft()), { draft: message });
});

test("what the composer holds stays, after the message", () => {
  const message = draft({ text: "queued", attachments: [file("f")], references: [code("r", 1)], comments: [comment("c")] });
  const typed = draft({ text: "typed", attachments: [file("g")], references: [code("s", 2)], comments: [comment("d")] });
  assert.deepEqual(mergeDraft(message, typed), {
    draft: {
      text: "queued\ntyped",
      attachments: [file("f"), file("g")],
      references: [code("r", 1), code("s", 2)],
      comments: [comment("c"), comment("d")],
    },
  });
});

test("the same lines or comment are there once, the composer's comment being the newer one", () => {
  const message = draft({ text: "queued", references: [code("r")], comments: [comment("c", "old")] });
  const typed = draft({ references: [code("s")], comments: [comment("c", "new")] });
  assert.deepEqual(mergeDraft(message, typed), {
    draft: draft({ text: "queued", references: [code("r")], comments: [comment("c", "new")] }),
  });
});

test("nothing is dropped to fit: what goes over a limit is told", () => {
  const message = draft({ text: "queued", attachments: [file("q")], references: [code("q", 0)], comments: [comment("q")] });
  const files = draft({ attachments: many(MAX_ATTACHMENTS, (i) => file(`f${i}`)) });
  const references = draft({ references: many(MAX_REFERENCES, (i) => code(`r${i}`, i + 1)) });
  const comments = draft({ comments: many(MAX_REFERENCES, (i) => comment(`c${i}`)) });
  assert.deepEqual(mergeDraft(message, files), { over: "files" });
  assert.deepEqual(mergeDraft(message, references), { over: "code references" });
  assert.deepEqual(mergeDraft(message, comments), { over: "comments" });
});
