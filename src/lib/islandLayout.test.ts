import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CARD_HEIGHT,
  CHIP_HEIGHT,
  CHIP_WIDTH,
  COLUMN_CARD_WIDTH,
  GAP,
  HEAD_HEIGHT,
  islandLayout,
  rowSize,
  shellSize,
  showsDetail,
} from "./islandLayout.ts";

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

const closed = { slot: 780, room: 900, content: 60, tall: false, panel: null };

test("a closed chip is as wide as its face, never under the chip's width", () => {
  const small = shellSize(closed);
  assert.deepEqual([small.width, small.height, small.dockHeight], [CHIP_WIDTH, CHIP_HEIGHT, CHIP_HEIGHT]);
  // Centred: the face and both paddings fill it, border apart.
  assert.equal(small.pad, 35);
  assert.equal(shellSize({ ...closed, content: 201 }).width, 224);
  assert.equal(shellSize({ ...closed, content: 2000 }).width, 780);
});

test("a two line chip is a card", () => {
  const card = shellSize({ ...closed, tall: true });
  assert.deepEqual([card.width, card.height, card.pad], [COLUMN_CARD_WIDTH, CARD_HEIGHT, 10]);
  assert.equal(shellSize({ ...closed, tall: true, slot: 200 }).width, 200);
});

test("a panel in the flow takes its own height, and the chat moves with it", () => {
  const open = shellSize({ ...closed, panel: { room: "flow", width: 320, height: 100 } });
  assert.deepEqual([open.width, open.height, open.dockHeight], [320, HEAD_HEIGHT + 102, HEAD_HEIGHT + 102]);
  // The closed size stays known, to shrink back into.
  assert.deepEqual([open.chipWidth, open.chipHeight], [CHIP_WIDTH, CHIP_HEIGHT]);
  assert.equal(shellSize({ ...closed, room: 90, panel: { room: "flow", width: 320, height: 400 } }).height, 90);
});

test("a panel over the chat takes the room, and the dock keeps the chip's height", () => {
  const panel = { room: "over", width: 780, height: 0 } as const;
  const open = shellSize({ ...closed, panel });
  assert.deepEqual([open.width, open.height, open.dockHeight], [780, 560, CHIP_HEIGHT]);
  assert.equal(shellSize({ ...closed, room: 300, panel }).height, 284);
  assert.equal(shellSize({ ...closed, room: 0, panel }).height, HEAD_HEIGHT + 2);
  assert.equal(shellSize({ ...closed, slot: 401, panel }).width, 402);
});

test("two actions both say their detail, more only the first", () => {
  assert.deepEqual([0, 1].map((i) => showsDetail(i, 2)), [true, true]);
  assert.deepEqual([0, 1, 2].map((i) => showsDetail(i, 3)), [true, false, false]);
});

const ACTIONS = [
  { title: 45, detail: 40 },
  { title: 30, detail: 0 },
];

test("a row is as wide as its segments", () => {
  // Two segments of 39 and their titles, one detail with its gap, a hairline and two borders.
  assert.deepEqual(rowSize(ACTIONS, 780), { width: 202, details: true, tight: false });
});

test("a narrow row drops the details first, then cuts the titles, never past the slot", () => {
  assert.deepEqual(rowSize(ACTIONS, 180), { width: 156, details: false, tight: false });
  assert.deepEqual(rowSize(ACTIONS, 120), { width: 120, details: false, tight: true });
});

test("a row is the chip's closed size", () => {
  const row = shellSize({ ...closed, row: 202 });
  assert.deepEqual([row.width, row.chipWidth, row.height, row.pad], [202, 202, CHIP_HEIGHT, 10]);
});
