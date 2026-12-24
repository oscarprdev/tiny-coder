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
