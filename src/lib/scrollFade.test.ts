import assert from "node:assert/strict";
import { test } from "node:test";
import { fadeClasses, hasMoreAbove, hasMoreBelow, hasPassedTop } from "./scrollFade.ts";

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

test("a scroller fades at the ends it goes on past, and at neither at rest", () => {
  assert.equal(fadeClasses({ above: false, below: false }), "scroll-fade fade-top");
  assert.equal(fadeClasses({ above: false, below: true }), "scroll-fade fade-top has-more");
  assert.equal(fadeClasses({ above: true, below: false }), "scroll-fade fade-top has-above");
  assert.equal(fadeClasses({ above: true, below: true }), "scroll-fade fade-top has-above has-more");
});

test("a box has passed the top once it starts above the view", () => {
  assert.equal(hasPassedTop({ top: 80 }, 100), true);
  assert.equal(hasPassedTop({ top: 100 }, 100), false);
  assert.equal(hasPassedTop({ top: 99.5 }, 100), false);
  assert.equal(hasPassedTop({ top: 140 }, 100), false);
});
