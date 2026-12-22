import { highlightLines, type CodeSpan } from "./highlight";
import type { DiffHunk, DiffLine, DiffLineKind, FileDiff } from "./types";

/** Part of a line, as offsets into its text. */
type Range = [start: number, end: number];

export interface RowSpan extends CodeSpan {
  /** The words that make this line differ from the one it replaced, or that replaced it. */
  changed: boolean;
}

/** A line as it shows: its numbers in the old and the new file, and its coloured text. */
export interface HunkRow {
  kind: DiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  spans: RowSpan[];
}

/** Past this many characters, or pairs of words to compare, a line is only marked as a whole. */
const MAX_COMPARED_CHARS = 600;
const MAX_COMPARED_PAIRS = 20_000;
/** Lines that share less than this of their text are different lines, not one that changed. */
const MIN_SHARED = 0.4;

const words = (text: string) => text.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];

/** For each side, which of its words the other side has in the same order. */
function sharedWords(a: string[], b: string[]): [boolean[], boolean[]] {
  // The longest common subsequence of a[i..] and b[j..], row by row.
  const width = b.length + 1;
  const best = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      best[i * width + j] =
        a[i] === b[j] ? best[(i + 1) * width + j + 1]! + 1 : Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!);
    }
  }
  const inA = a.map(() => false);
  const inB = b.map(() => false);
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      inA[i++] = true;
      inB[j++] = true;
    } else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i++;
    else j++;
  }
  return [inA, inB];
}

/** The runs of words that aren't shared. A space between two of them belongs to the run. */
function changedRanges(list: string[], shared: boolean[]): Range[] {
  const ranges: Range[] = [];
  let at = 0;
  list.forEach((word, i) => {
    const isBetween = !word.trim() && shared[i - 1] === false && shared[i + 1] === false;
    if (!shared[i] || isBetween) {
      const last = ranges[ranges.length - 1];
      if (last?.[1] === at) last[1] = at + word.length;
      else ranges.push([at, at + word.length]);
    }
    at += word.length;
  });
  return ranges;
}

/** What changed between two versions of a line; nothing when they are too different to say. */
function compareLines(before: string, after: string): [Range[], Range[]] {
  const nothing: [Range[], Range[]] = [[], []];
  if (Math.max(before.length, after.length) > MAX_COMPARED_CHARS) return nothing;
  const a = words(before);
  const b = words(after);
  if (a.length * b.length > MAX_COMPARED_PAIRS) return nothing;
  const [inA, inB] = sharedWords(a, b);
  const size = (list: string[], has: (i: number) => boolean) => list.reduce((n, w, i) => (has(i) ? n + w.trim().length : n), 0);
  const longest = Math.max(size(a, () => true), size(b, () => true));
  if (longest === 0 || size(a, (i) => inA[i]!) / longest < MIN_SHARED) return nothing;
  return [changedRanges(a, inA), changedRanges(b, inB)];
}

/** Cuts coloured spans where the changed parts start and end. */
function markSpans(spans: CodeSpan[], ranges: Range[]): RowSpan[] {
  const result: RowSpan[] = [];
  let at = 0;
  for (const { text, className } of spans) {
    const end = at + text.length;
    let from = at;
    for (const [start, stop] of ranges) {
      if (stop <= from || start >= end) continue;
      if (start > from) result.push({ text: text.slice(from - at, start - at), className, changed: false });
      const cut = Math.min(stop, end);
      result.push({ text: text.slice(Math.max(start, from) - at, cut - at), className, changed: true });
      from = cut;
    }
    if (from < end) result.push({ text: text.slice(from - at), className, changed: false });
    at = end;
  }
  return result;
}

/** A hunk's lines one below the other: where some were replaced, the removed ones, then the added ones. */
export function hunkRows(hunk: DiffHunk, file: FileDiff): HunkRow[] {
  const { lines } = hunk;
  // Each file is coloured on its own: together, a removed quote would open a string in the new one.
  const paint = (path: string, without: DiffLineKind) => {
    const own = lines.filter((line) => line.kind !== without);
    const spans = highlightLines(
      own.map((line) => line.text),
      path,
    );
    return new Map(own.map((line, i) => [line, spans[i] ?? []]));
  };
  const before = paint(file.oldPath ?? file.path, "add");
  const after = paint(file.path, "remove");
  const row = (line: DiffLine, ranges: Range[] = []): HunkRow => ({
    kind: line.kind,
    oldLine: line.oldLine,
    newLine: line.newLine,
    spans: markSpans((line.kind === "remove" ? before : after).get(line) ?? [], ranges),
  });

  const rows: HunkRow[] = [];
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  const flush = () => {
    // The first removed line is compared with the first added one, and so on.
    const pairs = removed.slice(0, added.length).map((line, i) => compareLines(line.text, added[i]!.text));
    rows.push(...removed.map((line, i) => row(line, pairs[i]?.[0])), ...added.map((line, i) => row(line, pairs[i]?.[1])));
    removed = [];
    added = [];
  };
  for (const line of lines) {
    if (line.kind === "remove") {
      if (added.length > 0) flush();
      removed.push(line);
    } else if (line.kind === "add") added.push(line);
    else {
      flush();
      rows.push(row(line));
    }
  }
  flush();
  return rows;
}
