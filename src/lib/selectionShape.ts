/** The geometry of the drawn selection: line boxes into one outline, easing, and which lines are selected. No DOM. */

/** The selected part of one line. `key` tells the same line apart from one frame to the next. */
export interface LineBox {
  key: number;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

export interface Span {
  y1: number;
  y2: number;
}

type Point = [number, number];

/** A line narrower than this has nothing to show. */
const MIN_WIDTH = 0.5;

/** An SVG path around the lines: one outline for those that touch, with rounded corners. */
export function shapePath(lines: LineBox[], radius: number): string {
  return blocksOf(lines)
    .map((block) => roundedPath(outline(joinEdges(block, radius * 2)), radius))
    .join("");
}

function blocksOf(lines: LineBox[]): LineBox[][] {
  const blocks: LineBox[][] = [];
  for (const line of lines) {
    if (line.x2 - line.x1 < MIN_WIDTH) continue;
    const block = blocks[blocks.length - 1];
    const prev = block?.[block.length - 1];
    if (block && prev && Math.abs(line.y1 - prev.y2) <= 1 && line.x1 < prev.x2 && prev.x1 < line.x2) block.push(line);
    else blocks.push([line]);
  }
  return blocks;
}

/** Makes neighbouring edges closer than `tolerance` one edge: a step too small to round looks broken. */
function joinEdges(block: LineBox[], tolerance: number): LineBox[] {
  const lines = block.map((l) => ({ ...l }));
  const join = (a: LineBox, b: LineBox) => {
    if (Math.abs(a.x1 - b.x1) < tolerance) a.x1 = b.x1 = Math.min(a.x1, b.x1);
    if (Math.abs(a.x2 - b.x2) < tolerance) a.x2 = b.x2 = Math.max(a.x2, b.x2);
  };
  // Both ways, so a run of small steps ends up on one edge.
  for (let i = 1; i < lines.length; i++) join(lines[i - 1]!, lines[i]!);
  for (let i = lines.length - 2; i >= 0; i--) join(lines[i]!, lines[i + 1]!);
  return lines;
}

/** The corners of a block, clockwise: down its right side, then up its left. */
function outline(block: LineBox[]): Point[] {
  const bottom = (i: number) => block[i + 1]?.y1 ?? block[i]!.y2;
  const points: Point[] = [];
  block.forEach((l, i) => points.push([l.x2, l.y1], [l.x2, bottom(i)]));
  for (let i = block.length - 1; i >= 0; i--) points.push([block[i]!.x1, bottom(i)], [block[i]!.x1, block[i]!.y1]);

  const around = (list: Point[], i: number) => [list[(i + list.length - 1) % list.length]!, list[(i + 1) % list.length]!] as const;
  const unique = points.filter((p, i) => {
    const [prev] = around(points, i);
    return p[0] !== prev[0] || p[1] !== prev[1];
  });
  // Points in the middle of a straight edge are not corners.
  return unique.filter((p, i) => {
    const [prev, next] = around(unique, i);
    return !((prev[0] === p[0] && next[0] === p[0]) || (prev[1] === p[1] && next[1] === p[1]));
  });
}

function roundedPath(points: Point[], radius: number): string {
  const count = points.length;
  const length = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const toward = (from: Point, to: Point, distance: number): Point => {
    const share = distance / length(from, to);
    return [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share];
  };
  const text = ([x, y]: Point) => `${Math.round(x * 100) / 100} ${Math.round(y * 100) / 100}`;
  const corners = points.map((point, i) => {
    const prev = points[(i + count - 1) % count]!;
    const next = points[(i + 1) % count]!;
    const r = Math.min(radius, length(point, prev) / 2, length(point, next) / 2);
    return { point, enter: toward(point, prev, r), leave: toward(point, next, r) };
  });
  const turns = corners.map((c) => `L${text(c.enter)}Q${text(c.point)} ${text(c.leave)}`).join("");
  return `M${text(corners[count - 1]!.leave)}${turns}Z`;
}

/** Moves a value `amount` (0 to 1) of the way to its target, landing on it when close. */
function step(from: number, to: number, amount: number) {
  const next = from + (to - from) * amount;
  return Math.abs(to - next) < 0.5 ? to : next;
}

/** One frame of the shape following the selection. A new line grows from its left edge. */
export function easeLines(current: LineBox[], target: LineBox[], amount: number) {
  const known = new Map(current.map((l) => [l.key, l]));
  let settled = true;
  const lines = target.map((to) => {
    const from = known.get(to.key);
    const x1 = step(from?.x1 ?? to.x1, to.x1, amount);
    const x2 = step(from?.x2 ?? to.x1, to.x2, amount);
    if (x1 !== to.x1 || x2 !== to.x2) settled = false;
    return { ...to, x1, x2 };
  });
  return { lines, settled };
}

/** The same for the bar beside the line numbers: a new one grows down from its top. */
export function easeSpan(current: Span | null, target: Span, amount: number) {
  const y1 = step(current?.y1 ?? target.y1, target.y1, amount);
  const y2 = step(current?.y2 ?? target.y1, target.y2, amount);
  return { span: { y1, y2 }, settled: y1 === target.y1 && y2 === target.y2 };
}

/** The offset each line of a text starts at. */
export function lineStarts(value: string): number[] {
  const starts = [0];
  for (let i = value.indexOf("\n"); i !== -1; i = value.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}

/** The 0-based line an offset is on. */
export function lineAt(starts: number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  return low;
}

export interface TextSpan {
  line: number;
  lineStart: number;
  from: number;
  to: number;
  /** The selection goes on past this line's end. */
  newline: boolean;
}

/**
 * The lines `[start, end)` of a text covers, 0-based, and the selected part of each one
 * between `first` and `last` (those in view).
 */
export function selectedSpans(starts: number[], length: number, start: number, end: number, first: number, last: number) {
  if (end <= start) return null;
  const startLine = lineAt(starts, start);
  const endLine = lineAt(starts, end - 1);
  const spans: TextSpan[] = [];
  for (let line = Math.max(startLine, first); line <= Math.min(endLine, last); line++) {
    const lineStart = starts[line]!;
    const lineEnd = line + 1 < starts.length ? starts[line + 1]! - 1 : length;
    spans.push({ line, lineStart, from: Math.max(start, lineStart), to: Math.min(end, lineEnd), newline: end > lineEnd });
  }
  return { startLine, endLine, spans };
}
