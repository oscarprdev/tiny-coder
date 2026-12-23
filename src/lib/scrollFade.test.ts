import assert from "node:assert/strict";
import { test } from "node:test";
import { hasMoreAbove, hasMoreBelow } from "./scrollFade.ts";

const view = (scrollTop: number) => ({ scrollTop, clientHeight: 100, scrollHeight: 300 });

test("there is more until the end is reached", () => {
  assert.equal(hasMoreBelow(view(0)), true);
  assert.equal(hasMoreBelow(view(150)), true);
  assert.equal(hasMoreBelow(view(200)), false);
});

test("content that fits has nothing below", () => {
  assert.equal(hasMoreBelow({ scrollTop: 0, clientHeight: 100, scrollHeight: 100 }), false);
});

test("a rounding pixel or the bottom padding is not more content", () => {
  assert.equal(hasMoreBelow(view(199.5)), false);
  assert.equal(hasMoreBelow(view(170), 30), false);
  assert.equal(hasMoreBelow(view(168), 30), true);
});

test("there is more above once the content has gone past the top", () => {
  assert.equal(hasMoreAbove(view(0)), false);
  assert.equal(hasMoreAbove(view(2)), true);
  assert.equal(hasMoreAbove(view(200)), true);
});

test("a rounding pixel or the top padding is not more content above", () => {
  assert.equal(hasMoreAbove(view(0.5)), false);
  assert.equal(hasMoreAbove(view(-20)), false);
  assert.equal(hasMoreAbove(view(16), 16), false);
  assert.equal(hasMoreAbove(view(18), 16), true);
});
