/**
 * What the code viewer draws and follows by hand, so a caret or pointer move renders
 * nothing in React: the current line, the matching brackets, the link under ⌘, the
 * caret's status and the line numbers' selection. Positions are measured on the
 * highlighted layer, which lays out the same text as the textarea.
 */

import { caretStatus, linesRange, matchBracket } from "../../lib/editorEdit";
import { type EditorView, saveView } from "../../lib/editorViews";
import { type Target, targetAt } from "../../lib/navigate";
import { scheduleSelectionRead } from "../../lib/selectionPainter";
import { lineAt, lineStarts } from "../../lib/selectionShape";
import { textIndex } from "../../lib/textIndex";
import { onSelectionEnd } from "../chat/SelectionTooltip";

/** `.editor-input` in app.css: its line height and top padding. */
const LINE = 20;
const TOP = 8;
/** Where the underline sits in its line. */
const UNDERLINE = 16;

export interface Point {
  x: number;
  y: number;
}

export interface EditorParts {
  rootId: string;
  path: string;
  input: HTMLTextAreaElement;
  text: HTMLElement;
  gutter: HTMLElement;
  /** Holds the gutter and the brighter number over it. */
  gutterPane: HTMLElement;
  lineBand: HTMLElement;
  lineNumber: HTMLElement;
  openBracket: HTMLElement;
  closeBracket: HTMLElement;
  link: HTMLElement;
  status: () => HTMLElement | null;
  /** The pointer let go of a selection made on the line numbers. */
  onSelected: (x: number, y: number) => void;
  /** Something to follow was picked, at `at` on screen, on the 1-based `line`. */
  onDefinition: (target: Target | null, at: Point, line: number) => void;
}

export type EditorController = ReturnType<typeof createEditorView>;

export function createEditorView(parts: EditorParts) {
  const { rootId, path, input, text, gutter, gutterPane, lineBand, lineNumber, openBracket, closeBracket, link } = parts;
  const range = document.createRange();
  let index: ReturnType<typeof textIndex> | null = null;
  let cached = { value: "", starts: [0] };
  let bracket: { value: string; caret: number; pair: [number, number] | null } | null = null;
  let frame = 0;
  let linkFrame = 0;
  let pointer: Point | null = null;
  let stopDrag = () => {};

  const starts = () => {
    const { value } = input;
    if (cached.value !== value) cached = { value, starts: lineStarts(value) };
    return cached.starts;
  };

  const clampLine = (line: number) => Math.min(Math.max(0, line), starts().length - 1);

  /** Where `[from, to)` shows, or null while the highlight has not caught up. */
  const rectOf = (from: number, to: number) => {
    if (!index || index.first !== text.firstChild) index = textIndex(text);
    if (index.length < to) return null;
    range.setStart(...index.point(from));
    range.setEnd(...index.point(to));
    return range.getBoundingClientRect();
  };

  const sync = () => {
    gutter.scrollTop = input.scrollTop;
    text.scrollTop = input.scrollTop;
    text.scrollLeft = input.scrollLeft;
  };

  const placeBracket = (box: HTMLElement, offset: number | undefined) => {
    const rect = offset === undefined ? null : rectOf(offset, offset + 1);
    box.hidden = !rect;
    if (!rect || offset === undefined) return;
    const left = rect.left - box.parentElement!.getBoundingClientRect().left;
    const top = TOP + lineAt(starts(), offset) * LINE - input.scrollTop;
    box.style.width = `${rect.width}px`;
    box.style.transform = `translate(${left}px, ${top}px)`;
  };

  const paint = () => {
    const { value, selectionStart: start, selectionEnd: end, scrollTop } = input;
    const lines = starts();
    const backward = input.selectionDirection === "backward";
    const caret = backward ? start : end;
    const first = lineAt(lines, start);
    // A selection that ends where a line starts does not reach it.
    const last = lineAt(lines, end > start ? end - 1 : end);
    const caretLine = !backward && end > start ? last : lineAt(lines, caret);

    const oneLine = first === last;
    lineBand.hidden = lineNumber.hidden = !oneLine;
    if (oneLine) {
      const move = `translateY(${TOP + first * LINE - scrollTop}px)`;
      lineBand.style.transform = lineNumber.style.transform = move;
      lineNumber.textContent = String(first + 1);
    }

    const status = parts.status();
    if (status) status.textContent = caretStatus(lines, start, end, backward);

    // Hidden, it has no scroll to remember.
    if (input.clientHeight > 0) {
      const lineStart = lines[caretLine] ?? 0;
      const lineEnd = lines[caretLine + 1] === undefined ? value.length : lines[caretLine + 1]! - 1;
      const column = Math.min(caret, lineEnd) - lineStart;
      saveView(rootId, path, { line: caretLine + 1, column, top: scrollTop, left: input.scrollLeft });
    }

    let pair: [number, number] | null = null;
    if (start === end && document.activeElement === input) {
      if (!bracket || bracket.caret !== end || bracket.value !== value) {
        bracket = { value, caret: end, pair: matchBracket(value, end) };
      }
      pair = bracket.pair;
    }
    placeBracket(openBracket, pair?.[0]);
    placeBracket(closeBracket, pair?.[1]);
  };

  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      paint();
    });
  };

  const select = (start: number, end: number, direction?: "forward" | "backward") => {
    const before = document.activeElement;
    input.setSelectionRange(start, end, direction);
    // Some WebKit versions focus a field whose selection is set.
    if (before !== input && document.activeElement === input) {
      input.blur();
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    }
    schedule();
  };

  // ---------- The link under ⌘ ----------

  /** The offset of the character under a point, or null over none. */
  const offsetAt = ({ x, y }: Point) => {
    const box = input.getBoundingClientRect();
    if (y < box.top || y > box.bottom) return null;
    const lines = starts();
    const line = Math.floor((y - box.top + input.scrollTop - TOP) / LINE);
    const from = lines[line];
    if (from === undefined) return null;
    const next = lines[line + 1];
    const to = next === undefined ? input.value.length : next - 1;
    if (from === to) return null;
    const whole = rectOf(from, to);
    if (!whole || x < whole.left || x >= whole.right) return null;
    let low = from;
    let high = to - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      const rect = rectOf(from, mid + 1);
      if (!rect) return null;
      if (rect.right > x) high = mid;
      else low = mid + 1;
    }
    return low;
  };

  /** The highlighter knows comments and strings that span lines, which one line does not show. */
  const isCode = (target: Target) => {
    if (!index || index.length < target.end) return true;
    const [node] = index.point(target.start);
    for (let el = node.parentElement; el && el !== text; el = el.parentElement) {
      const { classList } = el;
      if (classList.contains("hljs-subst")) return true;
      if (classList.contains("hljs-comment")) return false;
      if (["hljs-string", "hljs-regexp"].some((name) => classList.contains(name))) return target.specifier;
      if (["hljs-keyword", "hljs-number", "hljs-literal"].some((name) => classList.contains(name))) return false;
    }
    return true;
  };

  const targetFor = (offset: number) => {
    const target = targetAt(input.value, offset, path);
    // Measuring it first brings the index up to date.
    return target && rectOf(target.start, target.end) && isCode(target) ? target : null;
  };

  const clearLink = () => {
    cancelAnimationFrame(linkFrame);
    linkFrame = 0;
    link.hidden = true;
    input.classList.remove("is-linking");
  };

  const drawLink = () => {
    linkFrame = 0;
    const offset = pointer && offsetAt(pointer);
    const target = offset === null ? null : targetFor(offset);
    const rect = target && rectOf(target.start, target.end);
    if (!target || !rect) return clearLink();
    const left = rect.left - link.parentElement!.getBoundingClientRect().left;
    const top = TOP + lineAt(starts(), target.start) * LINE - input.scrollTop + UNDERLINE;
    link.hidden = false;
    link.style.width = `${rect.width}px`;
    link.style.transform = `translate(${left}px, ${top}px)`;
    input.classList.add("is-linking");
  };

  const scheduleLink = () => {
    if (!linkFrame) linkFrame = requestAnimationFrame(drawLink);
  };

  const follow = (target: Target | null, at: Point, offset: number) => {
    clearLink();
    parts.onDefinition(target, at, lineAt(starts(), offset) + 1);
  };

  const onMove = (e: MouseEvent) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (e.metaKey) scheduleLink();
    else clearLink();
  };
  const onLeave = () => {
    pointer = null;
    clearLink();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Meta" && pointer) scheduleLink();
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key === "Meta") clearLink();
  };

  // ---------- Line numbers ----------

  /** A click selects its line, a drag or Shift+click the lines up to it. */
  const pressGutter = (e: MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    stopDrag();
    const lines = starts();
    const lineUnder = (y: number) => clampLine(Math.floor((y - input.getBoundingClientRect().top + input.scrollTop - TOP) / LINE));
    const pressed = lineUnder(e.clientY);
    const { selectionStart: start, selectionEnd: end } = input;
    const from = input.selectionDirection === "backward" ? Math.max(start, end - 1) : start;
    const anchor = e.shiftKey ? lineAt(lines, from) : pressed;
    const take = (head: number) => {
      const chosen = linesRange(lines, input.value.length, anchor, head);
      input.setSelectionRange(chosen.start, chosen.end, head < anchor ? "backward" : "forward");
      scheduleSelectionRead();
      schedule();
    };
    input.focus({ preventScroll: true });
    take(pressed);

    const move = (event: MouseEvent) => {
      const box = input.getBoundingClientRect();
      if (event.clientY < box.top) input.scrollTop -= LINE;
      else if (event.clientY > box.bottom) input.scrollTop += LINE;
      take(lineUnder(event.clientY));
    };
    stopDrag = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", stopDrag);
      window.removeEventListener("blur", stopDrag);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", stopDrag);
    window.addEventListener("blur", stopDrag);
    // The press itself selects the line.
    onSelectionEnd(e, parts.onSelected, true);
  };

  // ---------- Listeners ----------

  const onScroll = () => {
    sync();
    clearLink();
    // At once: the band must not trail the text.
    paint();
  };
  const onInput = () => {
    clearLink();
    schedule();
  };
  const onSelectionChange = () => {
    if (document.activeElement === input) schedule();
  };

  const events = ["select", "keyup", "focus", "blur", "pointerdown", "pointerup"] as const;
  for (const name of events) input.addEventListener(name, schedule);
  input.addEventListener("input", onInput);
  input.addEventListener("scroll", onScroll, { passive: true });
  input.addEventListener("mousemove", onMove);
  input.addEventListener("mouseleave", onLeave);
  gutterPane.addEventListener("mousedown", pressGutter);
  document.addEventListener("selectionchange", onSelectionChange);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", clearLink);
  const resized = new ResizeObserver(schedule);
  resized.observe(input);

  return {
    /** Draws again in the next frame: the text or its highlight changed. */
    schedule,

    /** Puts the caret and the scroll where they were, or at the start. */
    restore(saved: EditorView | undefined) {
      const lines = starts();
      const line = clampLine((saved?.line ?? 1) - 1);
      const from = lines[line] ?? 0;
      const next = lines[line + 1];
      const to = next === undefined ? input.value.length : next - 1;
      const caret = from + Math.min(saved?.column ?? 0, to - from);
      select(caret, caret);
      input.scrollTop = saved?.top ?? 0;
      input.scrollLeft = saved?.left ?? 0;
      sync();
    },

    /** Puts the caret on a 1-based line, a third down the view. */
    jump(target: number) {
      const lines = starts();
      const line = clampLine(target - 1);
      const from = lines[line] ?? 0;
      const indent = /^[ \t]*/.exec(input.value.slice(from, lines[line + 1]))?.[0]?.length ?? 0;
      input.focus({ preventScroll: true });
      input.setSelectionRange(from + indent, from + indent);
      input.scrollTop = Math.max(0, TOP + line * LINE - input.clientHeight / 3);
      input.scrollLeft = 0;
      sync();
      paint();
    },

    /** ⌘click. The caret moves there, so Back returns to the click. */
    definitionAtPoint(at: Point) {
      const offset = offsetAt(at);
      if (offset === null) return;
      const target = targetFor(offset);
      input.focus({ preventScroll: true });
      input.setSelectionRange(offset, offset);
      paint();
      if (target) follow(target, at, offset);
    },

    /** F12. */
    definitionAtCaret() {
      const caret = input.selectionDirection === "backward" ? input.selectionStart : input.selectionEnd;
      const target = targetFor(caret) ?? targetFor(caret - 1);
      const offset = target?.start ?? caret;
      const rect = target && rectOf(target.start, target.end);
      const box = input.getBoundingClientRect();
      follow(target, rect ? { x: rect.left, y: rect.bottom + 4 } : { x: box.left, y: box.top }, offset);
    },

    destroy() {
      cancelAnimationFrame(frame);
      clearLink();
      stopDrag();
      resized.disconnect();
      for (const name of events) input.removeEventListener(name, schedule);
      input.removeEventListener("input", onInput);
      input.removeEventListener("scroll", onScroll);
      input.removeEventListener("mousemove", onMove);
      input.removeEventListener("mouseleave", onLeave);
      gutterPane.removeEventListener("mousedown", pressGutter);
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", clearLink);
      const status = parts.status();
      if (status) status.textContent = "";
    },
  };
}
