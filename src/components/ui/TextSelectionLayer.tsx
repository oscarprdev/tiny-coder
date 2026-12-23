import type { Ref } from "react";
import { createSelectionPainter, scheduleSelectionRead } from "../../lib/selectionPainter";
import type { LineBox } from "../../lib/selectionShape";
import { textLines, type TextRect } from "../../lib/textLines";
import { useSurface, watchLayout, type SelectionFx, type Surface } from "./SelectionLayer";

/** The drawn selection of flowing text: the chat's history and a sub-agent's thread. */

/** Measured this far above and below what is in view, so a small scroll shows no gap. */
const MARGIN = 200;

type Boundaries = [Node, number, Node, number];

const sameBounds = (a: Boundaries | null, b: Boundaries) => a !== null && a.every((part, i) => part === b[i]);

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** What holds a piece of text: what of it can be seen, and how it is set. */
interface Holder {
  clip: Box;
  selectable: boolean;
  /** Null for `normal`: the text's own height. */
  lineHeight: number | null;
}

function intersect(a: Box, b: Box): Box {
  return {
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  };
}

/** The rects of the selected text in view, against the container. */
function measure(container: HTMLElement, view: Element, range: Range): TextRect[] {
  const origin = container.getBoundingClientRect();
  const seen = view.getBoundingClientRect();
  const holders = new Map<Element, Holder>();
  const clips = new Map<Element, Box>();

  /** The container's own: rects out of view are dropped before they are kept. */
  const inView: Box = { left: -Infinity, top: seen.top - MARGIN, right: Infinity, bottom: seen.bottom + MARGIN };
  /** What the ancestors that don't overflow visibly leave of their content. */
  const clipOf = (element: Element): Box => {
    if (element === container) return inView;
    let clip = clips.get(element);
    if (clip) return clip;
    const outer = element.parentElement ? clipOf(element.parentElement) : inView;
    const { overflowX, overflowY } = getComputedStyle(element);
    clip = overflowX === "visible" && overflowY === "visible" ? outer : intersect(outer, element.getBoundingClientRect());
    clips.set(element, clip);
    return clip;
  };
  const holderOf = (element: Element): Holder => {
    let holder = holders.get(element);
    if (holder) return holder;
    const style = getComputedStyle(element);
    holder = {
      clip: clipOf(element),
      // Inherited in WebKit, and the body turns it off: only the text's own parent can tell.
      selectable: style.webkitUserSelect !== "none",
      lineHeight: parseFloat(style.lineHeight) || null,
    };
    holders.set(element, holder);
    return holder;
  };

  const walker = document.createTreeWalker(container, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
    if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
    if (node instanceof Text) return NodeFilter.FILTER_ACCEPT;
    const element = node as Element;
    if (element.hasAttribute("inert") || element.classList.contains("sel-layer")) return NodeFilter.FILTER_REJECT;
    const { top, bottom, height } = element.getBoundingClientRect();
    const away = height > 0 && (bottom < seen.top - MARGIN || top > seen.bottom + MARGIN);
    return away ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
  });

  const part = document.createRange();
  const rects: TextRect[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    const from = text === range.startContainer ? range.startOffset : 0;
    const to = text === range.endContainer ? range.endOffset : text.length;
    if (from >= to || !text.parentElement) continue;
    const { clip, selectable, lineHeight } = holderOf(text.parentElement);
    if (!selectable) continue;
    part.setStart(text, from);
    part.setEnd(text, to);
    for (const rect of part.getClientRects()) {
      const box = intersect(clip, rect);
      // No width is an empty line's break, which still shows.
      if (box.right < box.left || box.bottom <= box.top) continue;
      rects.push({
        x1: box.left - origin.left,
        x2: box.right - origin.left,
        y1: rect.top - origin.top,
        y2: rect.bottom - origin.top,
        lineHeight: lineHeight ?? rect.height,
        clipTop: clip.top - origin.top,
        clipBottom: clip.bottom - origin.top,
      });
    }
  }
  return rects;
}

function textSurface(svg: SVGSVGElement, container: HTMLElement): Surface | null {
  const view = container.parentElement;
  if (!view) return null;
  const painter = createSelectionPainter(svg);
  /** The boundaries of the range on screen, and of the one already swept. */
  let drawn: Boundaries | null = null;
  let swept: Boundaries | null = null;
  let lines: LineBox[] = [];
  let keys = 0;
  /** The layout changed since it was drawn. */
  let stale = false;

  const selected = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    return range.intersectsNode(container) ? range : null;
  };

  const refresh = () => {
    const range = selected();
    if (!range) {
      drawn = swept = null;
      lines = [];
      return painter.draw(null, false);
    }
    const next: Boundaries = [range.startContainer, range.startOffset, range.endContainer, range.endOffset];
    const same = sameBounds(drawn, next);
    if (same && !stale) return;
    drawn = next;
    stale = false;
    lines = textLines(measure(container, view, range), lines, () => keys++);
    painter.draw({ lines, bar: null }, !same);
  };

  const relayout = () => {
    stale = true;
  };
  const unwatch = watchLayout(container, relayout);
  // The view, or a block that scrolls inside it.
  const onScroll = () => {
    if (!drawn) return;
    relayout();
    scheduleSelectionRead();
  };
  view.addEventListener("scroll", onScroll, { capture: true, passive: true });

  return {
    refresh,
    copies: (e) => !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLInputElement) && selected() !== null,
    blink: painter.blink,
    sweep: () => {
      refresh();
      // A click on what can't be selected keeps the selection, which has had its light.
      if (!drawn || sameBounds(swept, drawn)) return;
      swept = drawn;
      painter.sweep();
    },
    destroy: () => {
      unwatch();
      view.removeEventListener("scroll", onScroll, { capture: true });
      painter.destroy();
    },
  };
}

/** Goes inside the container it draws over, which is `position: relative`; its parent is what scrolls. */
export function TextSelectionLayer({ ref }: { ref?: Ref<SelectionFx> }) {
  const svgRef = useSurface(ref, (svg) => (svg.parentElement ? textSurface(svg, svg.parentElement) : null));
  return <svg ref={svgRef} className="sel-layer" aria-hidden />;
}
