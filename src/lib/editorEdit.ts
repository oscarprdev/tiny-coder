/** What the code editor's keys do to a text, and what it shows about the caret. No DOM. */

import { lineAt } from "./selectionShape.ts";

export interface TextRange {
  start: number;
  end: number;
}

/** Replaces `[from, to)` with `text`, then selects `[start, end)`. */
export interface Edit extends TextRange {
  from: number;
  to: number;
  text: string;
}

const CLOSERS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const OPENERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
const QUOTES = ['"', "'", "`"];

const lineStartOf = (value: string, at: number) => (at <= 0 ? 0 : value.lastIndexOf("\n", at - 1) + 1);

const lineEndOf = (value: string, at: number) => {
  const next = value.indexOf("\n", at);
  return next === -1 ? value.length : next;
};

/** The whole lines a selection touches, without the last line break. One that ends where a line starts leaves it out. */
function lineBlock(value: string, { start, end }: TextRange) {
  const last = end > start && value[end - 1] === "\n" ? end - 1 : end;
  return { from: lineStartOf(value, start), to: lineEndOf(value, last) };
}

function linesIn(value: string, from: number, to: number) {
  let at = from;
  return value
    .slice(from, to)
    .split("\n")
    .map((text) => {
      const line = { at, text };
      at += text.length + 1;
      return line;
    });
}

/** `cut` characters at `at` replaced by `add`. */
interface Change {
  at: number;
  cut: number;
  add: string;
  /** It ends something: a caret right there stays before it. */
  closing?: boolean;
}

/** One edit for sorted changes inside `[from, to)`, with the selection following its text. */
function rewrite(value: string, sel: TextRange, from: number, to: number, changes: Change[]): Edit {
  let text = "";
  let done = from;
  for (const { at, cut, add } of changes) {
    text += value.slice(done, at) + add;
    done = at + cut;
  }
  text += value.slice(done, to);

  const selected = sel.end > sel.start;
  const move = (offset: number, isStart: boolean) => {
    let moved = offset;
    for (const { at, cut, add, closing } of changes) {
      // A selection also takes what is added at its edges.
      if (offset < at || (offset === at && cut === 0 && (selected ? isStart : closing))) continue;
      moved += offset >= at + cut ? add.length - cut : at - offset;
    }
    return moved;
  };
  const start = move(sel.start, true);
  return { from, to, text, start, end: selected ? move(sel.end, false) : start };
}

/** How many lines are enough to tell how a file indents. */
const SAMPLE_LINES = 1000;

/** A tab, or two or four spaces: the step the file mostly indents by. */
export function detectIndent(value: string): string {
  let tabs = 0;
  let spaces = 0;
  let twos = 0;
  let fours = 0;
  let previous = 0;
  for (const line of value.split("\n", SAMPLE_LINES)) {
    const text = line.trimStart();
    // A block comment's ` * ` lines are aligned, not indented.
    if (!text || text.startsWith("*")) continue;
    if (line.startsWith("\t")) {
      tabs++;
      continue;
    }
    const width = line.length - text.length;
    if (width) spaces++;
    if (width - previous === 2) twos++;
    else if (width - previous === 4) fours++;
    previous = width;
  }
  if (tabs > spaces) return "\t";
  return fours > twos ? "    " : "  ";
}

/** Tab: the next stop at the caret, or one level more on every selected line. */
export function indent(value: string, sel: TextRange, unit: string): Edit {
  const { from, to } = lineBlock(value, sel);
  const manyLines = value.slice(sel.start, sel.end).includes("\n");
  const wholeLine = sel.end > sel.start && sel.start === from && sel.end === to;
  if (!manyLines && !wholeLine) {
    const text = unit === "\t" ? unit : " ".repeat(unit.length - ((sel.start - from) % unit.length));
    const caret = sel.start + text.length;
    return { from: sel.start, to: sel.end, text, start: caret, end: caret };
  }
  const changes = linesIn(value, from, to)
    .filter((line) => line.text !== "")
    .map((line) => ({ at: line.at, cut: 0, add: unit }));
  return rewrite(value, sel, from, to, changes);
}

/** Shift+Tab: one level less on every selected line, or null when none has any. */
export function outdent(value: string, sel: TextRange, unit: string): Edit | null {
  const { from, to } = lineBlock(value, sel);
  const width = unit === "\t" ? 4 : unit.length;
  const changes = linesIn(value, from, to).flatMap(({ at, text }) => {
    const spaces = text.length - text.replace(/^ +/, "").length;
    const cut = text.startsWith("\t") ? 1 : spaces % width || Math.min(spaces, width);
    return cut ? [{ at, cut, add: "" }] : [];
  });
  return changes.length ? rewrite(value, sel, from, to, changes) : null;
}

/** Enter: the line's indentation, one level more inside what was just opened. */
export function newLine(value: string, { start, end }: TextRange, unit: string, path: string): Edit {
  const before = value.slice(lineStartOf(value, start), start);
  const lead = before.slice(0, before.length - before.trimStart().length);
  const last = before.trimEnd().slice(-1);
  const closer = CLOSERS[last];
  const opens = closer !== undefined || (last === ":" && /\.(pyi?|ya?ml)$/i.test(path));
  const text = `\n${lead}${opens ? unit : ""}`;
  const caret = start + text.length;
  // Between a pair, the closer goes to a line of its own.
  const rest = closer !== undefined && value[end] === closer ? `\n${lead}` : "";
  return { from: start, to: end, text: text + rest, start: caret, end: caret };
}

/** Whether the caret's line has an opener still waiting for its `closer`. */
function owesCloser(value: string, at: number, closer: string) {
  let open = 0;
  for (const char of value.slice(lineStartOf(value, at), lineEndOf(value, at))) {
    if (char === OPENERS[closer]) open++;
    else if (char === closer) open--;
  }
  return open > 0;
}

/** A typed bracket or quote: closes it, wraps the selection or steps over it. Null types it as is. */
export function typeChar(value: string, { start, end }: TextRange, char: string, path: string): Edit | null {
  const quote = QUOTES.includes(char);
  const closer = quote ? char : CLOSERS[char];
  if (start !== end) {
    if (!closer) return null;
    return { from: start, to: end, text: char + value.slice(start, end) + closer, start: start + 1, end: end + 1 };
  }
  const next = value[start] ?? "";
  if (next === char && (quote || (char in OPENERS && !owesCloser(value, start, char)))) {
    return { from: start, to: start, text: "", start: start + 1, end: start + 1 };
  }
  if (!closer || (next && !/[\s)\]}>,;:.]/.test(next))) return null;
  if (quote) {
    const prev = value[start - 1] ?? "";
    // An apostrophe, an escape, or the third of a triple quote.
    if (prev === char || prev === "\\" || /[\p{L}\p{N}_]/u.test(prev)) return null;
    // A Rust `'` is mostly a lifetime.
    if (char === "'" && path.endsWith(".rs")) return null;
  }
  return { from: start, to: start, text: char + closer, start: start + 1, end: start + 1 };
}

/** Backspace inside an empty pair takes both halves. */
export function backspacePair(value: string, { start, end }: TextRange): Edit | null {
  if (start !== end || start === 0) return null;
  const prev = value[start - 1] ?? "";
  const closer = QUOTES.includes(prev) ? prev : CLOSERS[prev];
  if (!closer || value[start] !== closer) return null;
  return { from: start - 1, to: start + 1, text: "", start: start - 1, end: start - 1 };
}

/** How far a pair is looked for, so a caret move stays cheap on a large file. */
const SCAN_LIMIT = 50_000;

/** Strings and comments are not told apart: brackets inside them count too. */
function partnerOf(value: string, at: number): number | null {
  const char = value[at];
  if (!char) return null;
  const closer = CLOSERS[char];
  const other = closer ?? OPENERS[char];
  if (!other) return null;
  const step = closer ? 1 : -1;
  let depth = 0;
  for (let i = at; i >= 0 && i < value.length && Math.abs(i - at) <= SCAN_LIMIT; i += step) {
    if (value[i] === char) depth++;
    else if (value[i] === other && --depth === 0) return i;
  }
  return null;
}

/** The pair of the bracket before the caret, else of the one after it: opener first. */
export function matchBracket(value: string, caret: number): [number, number] | null {
  for (const at of [caret - 1, caret]) {
    const found = partnerOf(value, at);
    if (found !== null) return found > at ? [at, found] : [found, at];
  }
  return null;
}

type CommentSyntax = { line: string } | { open: string; close: string };

/** By extension, or by the whole name for a file without one. */
const COMMENTS: [string, CommentSyntax][] = [
  ["ts tsx mts cts js jsx mjs cjs json jsonc rs go java kt swift c h cc cpp hpp scss sass less dart php zig", { line: "//" }],
  ["py pyi rb sh bash zsh fish bashrc zshrc zprofile profile yml yaml toml env conf ex exs", { line: "#" }],
  ["gitignore gitattributes dockerignore dockerfile makefile", { line: "#" }],
  ["sql lua", { line: "--" }],
  ["ini", { line: ";" }],
  ["css", { open: "/*", close: "*/" }],
  ["html htm xml svg md mdx vue", { open: "<!--", close: "-->" }],
];

function commentFor(path: string): CommentSyntax | null {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (name.startsWith("dockerfile") || name.startsWith(".env")) return { line: "#" };
  const kind = name.slice(name.lastIndexOf(".") + 1);
  return COMMENTS.find(([kinds]) => kinds.split(" ").includes(kind))?.[1] ?? null;
}

const indentOf = (text: string) => text.length - text.trimStart().length;

/** Cmd+/: comments the selected lines, or uncomments them when all of them are. */
export function toggleComment(value: string, sel: TextRange, path: string): Edit | null {
  const syntax = commentFor(path);
  if (!syntax) return null;
  const { from, to } = lineBlock(value, sel);

  if ("line" in syntax) {
    const token = syntax.line;
    const lines = linesIn(value, from, to);
    const written = lines.filter((line) => line.text.trim() !== "");
    if (written.length && written.every((line) => line.text.trimStart().startsWith(token))) {
      const removals = written.map(({ at, text }) => {
        const column = indentOf(text);
        return { at: at + column, cut: token.length + (text[column + token.length] === " " ? 1 : 0), add: "" };
      });
      return rewrite(value, sel, from, to, removals);
    }
    // At the shallowest indentation, so the block keeps its shape.
    const targets = written.length ? written : lines;
    const column = Math.min(...targets.map((line) => indentOf(line.text)));
    return rewrite(
      value,
      sel,
      from,
      to,
      targets.map((line) => ({ at: line.at + column, cut: 0, add: `${token} ` })),
    );
  }

  const { open, close } = syntax;
  const block = value.slice(from, to);
  const inner = block.trim();
  if (!inner) {
    const caret = to + open.length + 1;
    return { from: to, to, text: `${open}  ${close}`, start: caret, end: caret };
  }
  const head = from + indentOf(block);
  const tail = from + block.trimEnd().length;
  if (inner.length >= open.length + close.length && inner.startsWith(open) && inner.endsWith(close)) {
    const openCut = open.length + (value[head + open.length] === " " ? 1 : 0);
    let closeAt = tail - close.length;
    if (closeAt - 1 >= head + openCut && value[closeAt - 1] === " ") closeAt -= 1;
    return rewrite(value, sel, from, to, [
      { at: head, cut: openCut, add: "" },
      { at: closeAt, cut: tail - closeAt, add: "" },
    ]);
  }
  return rewrite(value, sel, from, to, [
    { at: head, cut: 0, add: `${open} ` },
    { at: tail, cut: 0, add: ` ${close}`, closing: true },
  ]);
}

/** Alt+Up / Down: the selected lines trade places with the one above or below. */
export function moveLines(value: string, sel: TextRange, step: -1 | 1): Edit | null {
  const { from, to } = lineBlock(value, sel);
  if (step < 0 ? from === 0 : to === value.length) return null;
  const moved = value.slice(from, to);
  if (step < 0) {
    const above = lineStartOf(value, from - 1);
    const shift = above - from;
    const text = `${moved}\n${value.slice(above, from - 1)}`;
    return { from: above, to, text, start: sel.start + shift, end: sel.end + shift };
  }
  const below = lineEndOf(value, to + 1);
  const other = value.slice(to + 1, below);
  const shift = other.length + 1;
  // A selection that took the line break has none left to take on the last line.
  return { from, to: below, text: `${other}\n${moved}`, start: sel.start + shift, end: Math.min(sel.end + shift, value.length) };
}

/** Shift+Alt+Up / Down: a copy of the selected lines, with the selection on the upper or the lower one. */
export function duplicateLines(value: string, sel: TextRange, step: -1 | 1): Edit {
  const { from, to } = lineBlock(value, sel);
  const text = `\n${value.slice(from, to)}`;
  const shift = step > 0 ? text.length : 0;
  return { from: to, to, text, start: sel.start + shift, end: sel.end + shift };
}

/** The selection of the 0-based lines from `anchor` to `head`, line breaks included. */
export function linesRange(starts: number[], length: number, anchor: number, head: number): TextRange {
  return { start: starts[Math.min(anchor, head)] ?? 0, end: starts[Math.max(anchor, head) + 1] ?? length };
}

/** `Ln 3, Col 5`, plus how much is selected. */
export function caretStatus(starts: number[], start: number, end: number, backward: boolean): string {
  const caret = backward ? start : end;
  const line = lineAt(starts, caret);
  const place = `Ln ${line + 1}, Col ${caret - (starts[line] ?? 0) + 1}`;
  return end > start ? `${place} · ${end - start} selected` : place;
}
