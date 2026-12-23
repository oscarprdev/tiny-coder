/** The geometry of a selection in flowing text: the rects of its pieces into one box per line. No DOM. */

import type { LineBox } from "./selectionShape";

/** One piece of selected text, with the line height it is set in. */
export interface TextRect {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
  lineHeight: number;
  /** What its blocks show of it from top to bottom. The rect itself is whole. */
  clipTop: number;
  clipBottom: number;
}

/** Rects measured against what shows of a box scrolled by `scrollTop`, as places in its content. */
export function scrolled(rects: TextRect[], scrollTop: number): TextRect[] {
  return rects.map((r) => ({
    ...r,
    y1: r.y1 + scrollTop,
    y2: r.y2 + scrollTop,
    clipTop: r.clipTop + scrollTop,
    clipBottom: r.clipBottom + scrollTop,
  }));
}

/** Lines closer than this meet: a paragraph is one outline, and paragraphs stay apart. */
const JOIN = 6;
/** What shows of a line with nothing wider selected, such as an empty one. */
const STUB = 6;

/**
 * The lines the rects make, top to bottom. A line keeps the key of the one `previous` had at its
 * height, so easing never jumps between unrelated lines.
 */
export function textLines(rects: TextRect[], previous: LineBox[], newKey: () => number): LineBox[] {
  const grown = rects.map(({ x1, x2, y1, y2, lineHeight, clipTop, clipBottom }) => {
    const centre = (y1 + y2) / 2;
    const bottom = centre + lineHeight / 2;
    return { centre, bottom, x1, x2, y1: Math.max(clipTop, centre - lineHeight / 2), y2: Math.min(clipBottom, bottom) };
  });
  grown.sort((a, b) => a.centre - b.centre);

  const lines: LineBox[] = [];
  /** Where the line's first piece ends: what is added later must not stretch what counts as the line. */
  let end = -Infinity;
  for (const { centre, bottom, x1, x2, y1, y2 } of grown) {
    const line = lines[lines.length - 1];
    if (line && centre < end) {
      line.x1 = Math.min(line.x1, x1);
      line.x2 = Math.max(line.x2, x2);
      line.y1 = Math.min(line.y1, y1);
      line.y2 = Math.max(line.y2, y2);
    } else {
      lines.push({ key: 0, x1, x2, y1, y2 });
      end = bottom;
    }
  }

  const free = new Set(previous);
  lines.forEach((line, i) => {
    const centre = (line.y1 + line.y2) / 2;
    const same = [...free].find((old) => old.y1 <= centre && centre < old.y2);
    if (same) free.delete(same);
    line.key = same ? same.key : newKey();
    line.x2 = Math.max(line.x2, line.x1 + STUB);
    const above = lines[i - 1];
    if (above && line.y1 - above.y2 < JOIN) above.y2 = line.y1 = (above.y2 + line.y1) / 2;
  });
  return lines;
}
