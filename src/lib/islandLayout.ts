/** Where the cards of the action island go once it opens. No imports to run, so it is tested alone. */

/** At least: it grows with what it says. */
export const CHIP_WIDTH = 132;
export const CHIP_HEIGHT = 28;
export const CARD_HEIGHT = 42;
export const GAP = 8;
export const COLUMN_CARD_WIDTH = 280;
/** A card in a row is never narrower. */
const ROW_CARD_MIN = 180;
/** More cards than this are laid out in rows. */
const COLUMN_LIMIT = 3;

export interface IslandLayout {
  columns: number;
  cardWidth: number;
  /** How many of the cards fit, from the first. */
  shown: number;
  /** How many do not, counted in one more cell after those shown. */
  more: number;
  /** From the chip's top to the top of the first row. */
  height: number;
  /** The place of cell `i`: its centre from the island's, its top from the chip's. */
  place: (i: number) => { x: number; y: number };
}

/** `width`: what the island may take. `room`: the space over the chip. */
export function islandLayout(count: number, width: number, room: number): IslandLayout {
  const maxColumns = count <= COLUMN_LIMIT ? 1 : Math.max(1, Math.floor((width + GAP) / (ROW_CARD_MIN + GAP)));
  const maxRows = Math.max(1, Math.floor(room / (CARD_HEIGHT + GAP)));
  let rows = Math.ceil(count / maxColumns);
  let shown = count;
  if (rows > maxRows) {
    rows = maxRows;
    shown = rows * maxColumns - 1;
  }
  const more = count - shown;
  const cells = shown + (more > 0 ? 1 : 0);
  // As even as the rows allow.
  const columns = cells > 0 ? Math.ceil(cells / rows) : 1;
  const used = Math.ceil(cells / columns);
  const cardWidth = columns === 1 ? Math.min(COLUMN_CARD_WIDTH, width) : (width - GAP * (columns - 1)) / columns;
  const place = (i: number) => {
    const row = Math.floor(i / columns);
    const inRow = row === used - 1 ? cells - row * columns : columns;
    const column = i - row * columns;
    return {
      x: (column - (inRow - 1) / 2) * (cardWidth + GAP),
      y: -(used - row) * (CARD_HEIGHT + GAP),
    };
  };
  return { columns, cardWidth, shown, more, height: used * (CARD_HEIGHT + GAP), place };
}

/** The header of an open island: `.island-head` in app.css. */
export const HEAD_HEIGHT = 40;
/** The most a panel over the chat takes, and what it leaves of the room. */
const OVER_WIDTH = 780;
const OVER_HEIGHT = 560;
const OVER_MARGIN = 16;
/** A chip's side padding and border. */
const CHIP_SIDES = 22;
const SIDE = 10;
/** The face's left padding once open. */
const OPEN_PAD = 12;

/** A segment of a row of actions: its paddings, icon, gap and a pixel so its title is not cut. */
const SEGMENT = 39;
const SEGMENT_GAP = 6;

/** Whether segment `index` of a row of `count` shows its detail; else its tooltip says it. */
export const showsDetail = (index: number, count: number) => index === 0 || count <= 2;

/** What a segment says, in its natural width. No detail is 0. */
export interface SegmentText {
  title: number;
  detail: number;
}

export interface RowSize {
  width: number;
  /** There is room for the details. */
  details: boolean;
  /** Titles are cut too. */
  tight: boolean;
}

/** A row of actions side by side, a hairline between them. Never wider than the slot. */
export function rowSize(segments: SegmentText[], slot: number): RowSize {
  // Hairlines and border.
  const lines = segments.length + 1;
  const bare = segments.reduce((sum, { title }) => sum + SEGMENT + title, lines);
  const full = segments.reduce((sum, { detail }) => sum + (detail > 0 ? SEGMENT_GAP + detail : 0), bare);
  const details = full <= slot;
  return { width: even(Math.min(details ? full : bare, slot)), details, tight: bare > slot };
}

export interface PanelSize {
  /** "flow": the chat moves up with it. "over": it lies over the chat. */
  room: "flow" | "over";
  width: number;
  /** Its content's own height; an "over" panel takes what there is instead. */
  height: number;
}

export interface ShellSize {
  chipWidth: number;
  chipHeight: number;
  width: number;
  height: number;
  /** What it takes of the column. */
  dockHeight: number;
  /** The face's left padding: centred in the chip, at the panel's left once open. */
  pad: number;
}

/** Whole and even, so what is centred on it lands on a pixel. */
const even = (n: number) => 2 * Math.round(n / 2);

/** `slot`: what the island may be wide. `room`: from the column's top to the chip's bottom. */
export function shellSize({
  slot,
  room,
  content,
  tall,
  row,
  panel,
}: {
  slot: number;
  room: number;
  /** The closed face's own width. */
  content: number;
  /** A two line chip, as wide as a card. */
  tall: boolean;
  /** The closed chip's width when it is a row of actions (`rowSize`). */
  row?: number;
  panel: PanelSize | null;
}): ShellSize {
  const chipWidth = row ?? even(Math.min(tall ? COLUMN_CARD_WIDTH : Math.max(CHIP_WIDTH, content + CHIP_SIDES), slot));
  const chipHeight = tall ? CARD_HEIGHT : CHIP_HEIGHT;
  if (!panel) {
    const pad = tall || row ? SIDE : Math.max(SIDE, Math.floor((chipWidth - 2 - content) / 2));
    return { chipWidth, chipHeight, width: chipWidth, height: chipHeight, dockHeight: chipHeight, pad };
  }
  const over = panel.room === "over";
  const width = even(Math.min(over ? OVER_WIDTH : panel.width, slot));
  // The borders too.
  const wanted = over ? Math.min(OVER_HEIGHT, room - OVER_MARGIN) : Math.min(HEAD_HEIGHT + panel.height + 2, room);
  const height = Math.round(Math.max(HEAD_HEIGHT + 2, wanted));
  return { chipWidth, chipHeight, width, height, dockHeight: over ? chipHeight : height, pad: OPEN_PAD };
}
