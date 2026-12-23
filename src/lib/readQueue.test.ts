import assert from "node:assert/strict";
import { test } from "node:test";
import { readQueue } from "./readQueue.ts";

/** A queue whose reads end when the test says so. */
function harness(wanted: (key: string) => boolean = () => true) {
  const reads: { key: string; isLoud: () => boolean; loudAtEnd?: boolean; finish: () => void }[] = [];
  const queue = readQueue((key, isLoud) => {
    return new Promise<void>((done) => {
      const read = {
        key,
        isLoud,
        loudAtEnd: undefined as boolean | undefined,
        finish: () => {
          read.loudAtEnd = isLoud();
          done();
        },
      };
      reads.push(read);
    });
  }, wanted);
  return { queue, reads };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("changes that land during a read cause one more, quiet read", async () => {
  const { queue, reads } = harness();
  queue.changed("a");
  queue.changed("a");
  queue.changed("a");
  assert.equal(reads.length, 1);
  reads[0]!.finish();
  await settle();
  assert.equal(reads.length, 2);
  reads[1]!.finish();
  await settle();
  assert.equal(reads.length, 2);
  assert.deepEqual(
    reads.map((r) => r.loudAtEnd),
    [false, false],
  );
});

test("a request joins the running read and makes it loud", async () => {
  const { queue, reads } = harness();
  queue.changed("a");
  const joined = queue.request("a");
  assert.equal(reads.length, 1);
  reads[0]!.finish();
  await joined;
  assert.equal(reads[0]!.loudAtEnd, true);
  assert.equal(queue.running("a"), undefined);
});

test("the read after a loud one is quiet again", async () => {
  const { queue, reads } = harness();
  void queue.request("a");
  queue.changed("a");
  reads[0]!.finish();
  await settle();
  reads[1]!.finish();
  await settle();
  assert.deepEqual(
    reads.map((r) => r.loudAtEnd),
    [true, false],
  );
});

test("nothing more is read for a folder no longer wanted", async () => {
  let open = true;
  const { queue, reads } = harness(() => open);
  queue.changed("a");
  queue.changed("a");
  open = false;
  reads[0]!.finish();
  await settle();
  assert.equal(reads.length, 1);
});

test("a dropped folder loses its pending read", async () => {
  const { queue, reads } = harness();
  queue.changed("a");
  queue.changed("a");
  queue.drop("a");
  reads[0]!.finish();
  await settle();
  assert.equal(reads.length, 1);
});

test("folders are read on their own", () => {
  const { queue, reads } = harness();
  queue.changed("a");
  queue.changed("b");
  assert.deepEqual(
    reads.map((r) => r.key),
    ["a", "b"],
  );
});
