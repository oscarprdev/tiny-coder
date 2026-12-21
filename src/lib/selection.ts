import type { DiffLine, FileDiff } from "./types";

/** The lines a selection covers: 1-based, inclusive, and the code of those whole lines. */
export interface SelectedLines {
  startLine: number;
  endLine: number;
  text: string;
  /** The numbers are old-file lines of removed code. */
  removed: boolean;
}

const countNewlines = (value: string, until: number) => {
  let n = 0;
  for (let i = value.indexOf("\n"); i !== -1 && i < until; i = value.indexOf("\n", i + 1)) n += 1;
  return n;
};

/** Lines covered by `[start, end)` in a text. A selection that ends at the start of a line leaves that line out. */
export function selectedLines(value: string, start: number, end: number): SelectedLines | null {
  if (end <= start || value.slice(start, end).trim() === "") return null;
  const last = value[end - 1] === "\n" ? end - 1 : end;
  const startLine = countNewlines(value, start) + 1;
  const endLine = countNewlines(value, last) + 1;
  return { startLine, endLine, text: value.split("\n").slice(startLine - 1, endLine).join("\n"), removed: false };
}

/**
 * Lines of a file's diff covered by the current text selection, read from the rows
 * (`data-hunk`, `data-line`) inside `root`. Null when nothing is selected or the
 * selection leaves `root` (another file).
 */
export function diffSelection(file: FileDiff, root: HTMLElement): SelectedLines | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;

  const lines: DiffLine[] = [];
  for (const row of root.querySelectorAll<HTMLElement>("tr[data-hunk]")) {
    const cell = row.querySelector(".code");
    if (!cell) continue;
    const cellRange = document.createRange();
    cellRange.selectNodeContents(cell);
    // The selection must overlap the code cell by at least a character. Boundary
    // compare reads "this point vs the source's": START_TO_END is this.end against
    // cell.start, END_TO_START is this.start against cell.end.
    const reachesCell = range.compareBoundaryPoints(Range.START_TO_END, cellRange) > 0;
    const leavesCell = range.compareBoundaryPoints(Range.END_TO_START, cellRange) < 0;
    if (!reachesCell || !leavesCell) continue;
    const line = file.hunks[Number(row.dataset.hunk)]?.lines[Number(row.dataset.line)];
    if (line) lines.push(line);
  }
  if (lines.length === 0) return null;

  // Added and unchanged lines count by their new-file number; only removed lines by the old one.
  const kept = lines.filter((l) => l.kind !== "remove");
  const removed = kept.length === 0;
  const numbers = (removed ? lines.map((l) => l.oldLine) : kept.map((l) => l.newLine)).filter((n): n is number => n !== null);
  if (numbers.length === 0) return null;
  return {
    startLine: Math.min(...numbers),
    endLine: Math.max(...numbers),
    text: lines.map((l) => l.text).join("\n"),
    removed,
  };
}
