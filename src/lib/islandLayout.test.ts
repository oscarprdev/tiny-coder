import assert from "node:assert/strict";
import { test } from "node:test";
import { CARD_HEIGHT, COLUMN_CARD_WIDTH, GAP, islandLayout } from "./islandLayout.ts";

const ROW = CARD_HEIGHT + GAP;
const places = (count: number, width = 780, room = 1000) => {
  const layout = islandLayout(count, width, room);
  return Array.from({ length: layout.shown + (layout.more > 0 ? 1 : 0) }, (_, i) => layout.place(i));
};
const perRow = (count: number, width = 780, room = 1000) => {
  const rows = new Map<number, number>();
  for (const { y } of places(count, width, room)) rows.set(y, (rows.get(y) ?? 0) + 1);
  return [...rows.values()];
};

test("three or fewer make one column, the first on top", () => {
  const layout = islandLayout(3, 780, 1000);
  assert.equal(layout.columns, 1);
  assert.equal(layout.cardWidth, COLUMN_CARD_WIDTH);
  assert.equal(layout.height, 3 * ROW);
  assert.deepEqual(places(3), [
    { x: 0, y: -3 * ROW },
    { x: 0, y: -2 * ROW },
    { x: 0, y: -ROW },
  ]);
});

test("four share one row of the whole width", () => {
  const layout = islandLayout(4, 780, 1000);
  assert.equal(layout.columns, 4);
  assert.equal(layout.cardWidth, 189);
  assert.equal(layout.height, ROW);
  assert.deepEqual(
    places(4).map((p) => p.x),
    [-295.5, -98.5, 98.5, 295.5],
  );
});

test("rows are balanced", () => {
  assert.deepEqual(perRow(5), [3, 2]);
  assert.deepEqual(perRow(7), [4, 3]);
  assert.deepEqual(perRow(9), [3, 3, 3]);
});

test("a last row that is not full is centred", () => {
  const [first, , , fourth, fifth] = places(5);
  const { cardWidth } = islandLayout(5, 780, 1000);
  assert.equal(first!.x, -(cardWidth + GAP));
  assert.equal(fourth!.x, -(cardWidth + GAP) / 2);
  assert.equal(fifth!.x, (cardWidth + GAP) / 2);
  assert.equal(fifth!.y, -ROW);
});

test("what does not fit is counted in the last cell", () => {
  const layout = islandLayout(10, 780, 2 * ROW);
  assert.equal(layout.shown, 7);
  assert.equal(layout.more, 3);
  assert.equal(layout.height, 2 * ROW);
  assert.deepEqual(perRow(10, 780, 2 * ROW), [4, 4]);
});

test("a column overflows the same way", () => {
  const layout = islandLayout(3, 780, 2 * ROW);
  assert.deepEqual([layout.columns, layout.shown, layout.more], [1, 1, 2]);
});

test("there is always one row", () => {
  const layout = islandLayout(6, 780, 0);
  assert.deepEqual([layout.shown, layout.more, layout.height], [3, 3, ROW]);
});

test("a narrow column takes what it has", () => {
  assert.equal(islandLayout(2, 200, 1000).cardWidth, 200);
  const layout = islandLayout(5, 300, 1000);
  assert.deepEqual([layout.columns, layout.cardWidth], [1, 280]);
});

test("none and one", () => {
  assert.deepEqual([islandLayout(0, 780, 1000).shown, islandLayout(0, 780, 1000).height], [0, 0]);
  assert.deepEqual(places(1), [{ x: 0, y: -ROW }]);
});
