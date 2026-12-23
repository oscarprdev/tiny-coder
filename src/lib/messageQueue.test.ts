import assert from "node:assert/strict";
import { test } from "node:test";
import { hold, holdAll, markSending, putBack, whenOver, type TurnOver } from "./messageQueue.ts";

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
