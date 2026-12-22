import { useEffect, useImperativeHandle, useRef, type Ref, type RefObject } from "react";
import { createSelectionPainter, registerSelectionSurface, scheduleSelectionRead, type SelectionSurface } from "../../lib/selectionPainter";
import { lineStarts, selectedSpans, type LineBox } from "../../lib/selectionShape";
import { useFonts } from "../../store/fonts";

/** The drawn selection of the code viewer and of a diff. The native one is transparent under it (app.css). */

export interface SelectionFx {
  /** The pointer let go of a selection. */
  sweep: () => void;
}

interface Surface extends SelectionSurface, SelectionFx {
  destroy: () => void;
}

/** How far a highlight goes past a line's text when the selection takes its line break. */
const BREAK_WIDTH = 6;
/** Kept off the bar's ends, so it stays inside the first and last lines. */
const BAR_INSET = 2;

/** `.editor-input`: its line height and padding in app.css. */
const EDITOR_LINE = 20;
const EDITOR_TOP = 8;
const EDITOR_LEFT = 4;
/** Lines measured above and below the ones in view. */
const OVERSCAN = 4;
/** `.diff-table .code` in app.css. */
const DIFF_LEFT = 8;

/** A surface's life: registered while mounted, and reachable through `ref` for the sweep. */
function useSurface(ref: Ref<SelectionFx> | undefined, create: (svg: SVGSVGElement) => Surface | null) {
  const svgRef = useRef<SVGSVGElement>(null);
  const surface = useRef<Surface | null>(null);
  useEffect(() => {
    const made = svgRef.current && create(svgRef.current);
    if (!made) return;
    surface.current = made;
    const unregister = registerSelectionSurface(made);
    return () => {
      unregister();
      made.destroy();
      surface.current = null;
    };
    // `create` only reads refs, so one surface lasts as long as the layer.
  }, []);
  useImperativeHandle(ref, () => ({ sweep: () => surface.current?.sweep() }), []);
  return svgRef;
}

/**
 * What was measured stops holding when the box changes size or the code font changes.
 * The redraw waits for the next frame, with every other read.
 */
function watchLayout(element: Element, invalidate: () => void) {
  const changed = () => {
    invalidate();
    scheduleSelectionRead();
  };
  const observer = new ResizeObserver(changed);
  observer.observe(element);
  // A new font keeps the box's size. The store applies it before telling.
  const unsubscribe = useFonts.subscribe((state, previous) => {
    if (state.overrides.code !== previous.overrides.code) changed();
  });
  return () => {
    observer.disconnect();
    unsubscribe();
  };
}

/** Where each text node of the highlighted code starts, to find the node of an offset. */
function textIndex(root: HTMLElement) {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let length = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    nodes.push(node);
    starts.push(length);
    length += node.length;
  }
  const point = (offset: number): [Text, number] => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return [nodes[low]!, Math.min(offset - starts[low]!, nodes[low]!.length)];
  };
  return { first: root.firstChild, length, point };
}

/**
 * A textarea does not say where its selection is, so it is measured on the highlighted
 * layer under it, which lays out the same text (tabs and wide characters included).
 */
function editorSurface(svg: SVGSVGElement, input: HTMLTextAreaElement, text: HTMLElement): Surface {
  const painter = createSelectionPainter(svg);
  const range = document.createRange();
  let index: ReturnType<typeof textIndex> | null = null;
  let value = "";
  let starts = [0];
  let drawnSelection = "";
  let drawnView = "";
  let version = 0;
  let dragFrame = 0;

  const refresh = () => {
    const { selectionStart: start, selectionEnd: end, scrollTop, scrollLeft, clientHeight } = input;
    painter.scroll(scrollLeft, scrollTop);
    if (document.activeElement !== input || start === end) {
      drawnSelection = drawnView = "";
      return painter.draw(null, false);
    }
    if (!index || index.first !== text.firstChild) {
      index = textIndex(text);
      version += 1;
    }
    // The highlight can lag behind a big edit; what shows stays until it catches up.
    if (index.length < end) return;
    if (value !== input.value) {
      value = input.value;
      starts = lineStarts(value);
    }
    const first = Math.floor((scrollTop - EDITOR_TOP) / EDITOR_LINE) - OVERSCAN;
    const last = Math.ceil((scrollTop + clientHeight - EDITOR_TOP) / EDITOR_LINE) + OVERSCAN;
    const selection = `${start}:${end}`;
    const view = `${selection}:${first}:${last}:${version}`;
    if (view === drawnView) return;
    const found = selectedSpans(starts, value.length, start, end, first, last);
    if (!found) return;

    const { point } = index;
    const origin = text.getBoundingClientRect().left - text.scrollLeft;
    const xOf = (lineStart: number, offset: number) => {
      if (offset === lineStart) return EDITOR_LEFT;
      range.setStart(...point(lineStart));
      range.setEnd(...point(offset));
      const rects = range.getClientRects();
      const rect = rects[rects.length - 1];
      return rect ? rect.right - origin : EDITOR_LEFT;
    };
    const top = (line: number) => EDITOR_TOP + line * EDITOR_LINE;
    const lines: LineBox[] = found.spans.map((s) => ({
      key: s.line,
      x1: xOf(s.lineStart, s.from),
      x2: xOf(s.lineStart, s.to) + (s.newline ? BREAK_WIDTH : 0),
      y1: top(s.line),
      y2: top(s.line + 1),
    }));
    const bar = { x: 0, y1: top(found.startLine) + BAR_INSET, y2: top(found.endLine + 1) - BAR_INSET };
    painter.draw({ lines, bar }, selection !== drawnSelection);
    drawnSelection = selection;
    drawnView = view;
  };

  const onScroll = () => {
    painter.scroll(input.scrollLeft, input.scrollTop);
    scheduleSelectionRead();
  };
  // Read every frame of a drag too: not every engine reports a textarea's selection as it moves.
  const follow = () => {
    refresh();
    dragFrame = requestAnimationFrame(follow);
  };
  const release = () => {
    cancelAnimationFrame(dragFrame);
    window.removeEventListener("pointerup", release);
    window.removeEventListener("pointercancel", release);
    window.removeEventListener("blur", release);
  };
  const press = () => {
    release();
    dragFrame = requestAnimationFrame(follow);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", release);
  };

  const events = ["select", "input", "keyup", "focus", "blur"] as const;
  for (const name of events) input.addEventListener(name, scheduleSelectionRead);
  input.addEventListener("scroll", onScroll, { passive: true });
  input.addEventListener("pointerdown", press);
  // `drawnSelection` stays, so the same selection is redrawn without easing.
  const unwatch = watchLayout(input, () => (drawnView = ""));

  return {
    refresh,
    copies: (e) => e.target === input && input.selectionStart !== input.selectionEnd,
    blink: painter.blink,
    sweep: () => {
      refresh();
      painter.sweep();
    },
    destroy: () => {
      unwatch();
      release();
      for (const name of events) input.removeEventListener(name, scheduleSelectionRead);
      input.removeEventListener("scroll", onScroll);
      input.removeEventListener("pointerdown", press);
      painter.destroy();
    },
  };
}

interface EditorSelectionLayerProps {
  ref?: Ref<SelectionFx>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  textRef: RefObject<HTMLElement | null>;
  /** The highlighted code: a new one means measuring again. */
  html: string;
  className?: string;
}

export function EditorSelectionLayer({ ref, inputRef, textRef, html, className }: EditorSelectionLayerProps) {
  const svgRef = useSurface(ref, (svg) =>
    inputRef.current && textRef.current ? editorSurface(svg, inputRef.current, textRef.current) : null,
  );
  useEffect(scheduleSelectionRead, [html]);
  return (
    <div className={`editor-selection ${className ?? ""}`} aria-hidden>
      <svg ref={svgRef} className="sel-layer" />
    </div>
  );
}

/** The row a selection's boundary is in; `fallback` when the boundary is outside the table. */
function rowAt(table: HTMLTableElement, node: Node, offset: number, fallback: number) {
  if (!table.contains(node)) return fallback;
  const row = (node instanceof Element ? node : node.parentElement)?.closest("tr");
  if (row) return row.rowIndex;
  const child = node.childNodes[offset];
  return child instanceof HTMLTableRowElement ? child.rowIndex : fallback;
}

type Boundaries = [Node, number, Node, number];

/** The rows are measured where they are in the diff's body, so the drawing scrolls with them. */
function diffSurface(svg: SVGSVGElement, body: HTMLElement): Surface & { reset: () => void } {
  const painter = createSelectionPainter(svg);
  const range = document.createRange();
  const cellRange = document.createRange();
  /** Text widths of whole lines: a drag measures each one once. */
  let widths = new WeakMap<Element, number>();
  /** The boundaries of the range on screen. */
  let drawn: Boundaries | null = null;
  /** The layout changed since it was drawn. */
  let stale = false;

  const selected = () => {
    const selection = window.getSelection();
    const table = body.querySelector("table");
    if (!table || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const current = selection.getRangeAt(0);
    return current.intersectsNode(table) ? { current, table } : null;
  };

  const reset = () => {
    drawn = null;
    widths = new WeakMap();
  };

  const refresh = () => {
    const found = selected();
    if (!found) {
      reset();
      return painter.draw(null, false);
    }
    const { current, table } = found;
    const next: Boundaries = [current.startContainer, current.startOffset, current.endContainer, current.endOffset];
    const same = drawn !== null && drawn.every((part, i) => part === next[i]);
    if (same && !stale) return;
    drawn = next;
    stale = false;

    const box = body.getBoundingClientRect();
    const originX = box.left - body.scrollLeft;
    const originY = box.top - body.scrollTop;
    const rows = table.rows;
    const firstRow = rowAt(table, current.startContainer, current.startOffset, 0);
    const lastRow = rowAt(table, current.endContainer, current.endOffset, rows.length - 1);
    const lines: LineBox[] = [];
    for (let i = firstRow; i <= lastRow; i++) {
      const cell = rows[i]?.cells[1];
      if (!cell) continue;
      cellRange.selectNodeContents(cell);
      // Ends before this line's text: nothing of it is selected.
      if (current.compareBoundaryPoints(Range.START_TO_END, cellRange) <= 0) continue;
      const rect = cell.getBoundingClientRect();
      const left = rect.left + DIFF_LEFT;
      const xOf = (node: Node, offset: number) => {
        range.selectNodeContents(cell);
        range.setEnd(node, offset);
        const rects = range.getClientRects();
        return rects[rects.length - 1]?.right ?? left;
      };
      const lineEnd = () => {
        let width = widths.get(cell);
        if (width === undefined) {
          width = xOf(cell, cell.childNodes.length) - rect.left;
          widths.set(cell, width);
        }
        return rect.left + width;
      };
      const startsInside = cell.contains(current.startContainer);
      // Starts after the text: only this line's break is selected.
      const onlyBreak = !startsInside && current.compareBoundaryPoints(Range.END_TO_START, cellRange) >= 0;
      const goesOn = current.compareBoundaryPoints(Range.END_TO_END, cellRange) > 0;
      const x1 = onlyBreak ? lineEnd() : startsInside ? xOf(current.startContainer, current.startOffset) : left;
      const x2 = goesOn ? lineEnd() + BREAK_WIDTH : xOf(current.endContainer, current.endOffset);
      lines.push({ key: i, x1: x1 - originX, x2: x2 - originX, y1: rect.top - originY, y2: rect.bottom - originY });
    }
    const top = lines[0];
    const bottom = lines[lines.length - 1];
    const numbers = rows[firstRow]?.cells[0];
    const bar =
      top && bottom && numbers
        ? { x: numbers.getBoundingClientRect().right - originX - 2, y1: top.y1 + BAR_INSET, y2: bottom.y2 - BAR_INSET }
        : null;
    painter.draw({ lines, bar }, !same);
  };

  const relayout = () => {
    stale = true;
    widths = new WeakMap();
  };
  const unwatch = watchLayout(body, relayout);
  // Off screen the rows are not laid out (`content-visibility`): measure again once they are.
  const onShown = () => {
    relayout();
    scheduleSelectionRead();
  };
  body.addEventListener("contentvisibilityautostatechange", onShown);

  return {
    refresh,
    reset,
    copies: (e) => !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLInputElement) && selected() !== null,
    blink: painter.blink,
    sweep: () => {
      refresh();
      painter.sweep();
    },
    destroy: () => {
      unwatch();
      body.removeEventListener("contentvisibilityautostatechange", onShown);
      painter.destroy();
    },
  };
}

interface DiffSelectionLayerProps {
  ref?: Ref<SelectionFx>;
  /** The diff being shown: a new one means measuring again. */
  version: unknown;
}

/** Goes inside `.diff-body`, next to its table. */
export function DiffSelectionLayer({ ref, version }: DiffSelectionLayerProps) {
  const made = useRef<ReturnType<typeof diffSurface> | null>(null);
  const svgRef = useSurface(ref, (svg) => (made.current = svg.parentElement ? diffSurface(svg, svg.parentElement) : null));
  useEffect(() => {
    made.current?.reset();
    scheduleSelectionRead();
  }, [version]);
  return <svg ref={svgRef} className="sel-layer" aria-hidden />;
}
