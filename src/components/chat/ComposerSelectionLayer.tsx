import type { RefObject } from "react";
import { chipsIn } from "../../lib/composerText";
import { CHIP_ATTRIBUTE, offsetAt, readField } from "../../lib/fieldDom";
import { createSelectionPainter, scheduleSelectionRead } from "../../lib/selectionPainter";
import type { LineBox } from "../../lib/selectionShape";
import { scrolled, textLines, type TextRect } from "../../lib/textLines";
import { useFonts } from "../../store/fonts";
import { useSurface, watchLayout, type Surface } from "../ui/SelectionLayer";
import { measure, sameBounds, type Boundaries } from "../ui/TextSelectionLayer";

const isChip = (element: Element) => element.hasAttribute(CHIP_ATTRIBUTE);

/** The selected chips, each one whole: its `/name` is copied whatever part of it is drawn. */
function chipRects(field: HTMLElement, range: Range): TextRect[] {
  const hosts = field.querySelectorAll(`[${CHIP_ATTRIBUTE}]`);
  if (hosts.length === 0) return [];
  // A boundary outside the field leaves that side of it all selected.
  const start = offsetAt(field, range.startContainer, range.startOffset) ?? 0;
  const end = offsetAt(field, range.endContainer, range.endOffset) ?? Infinity;
  const origin = field.getBoundingClientRect();
  const lineHeight = parseFloat(getComputedStyle(field).lineHeight);
  return chipsIn(readField(field), start, end).map((index) => {
    const host = hosts[index]!;
    const box = (host.firstElementChild ?? host).getBoundingClientRect();
    return {
      x1: box.left - origin.left,
      x2: box.right - origin.left,
      y1: box.top - origin.top,
      y2: box.bottom - origin.top,
      lineHeight,
      clipTop: -Infinity,
      clipBottom: Infinity,
    };
  });
}

/** Drawn in the field's content coordinates, so it moves with a tall draft as it scrolls. */
function composerSurface(svg: SVGSVGElement, field: HTMLElement): Surface {
  const painter = createSelectionPainter(svg);
  /** The boundaries of the range on screen. */
  let drawn: Boundaries | null = null;
  let lines: LineBox[] = [];
  let keys = 0;
  /** The text or its layout changed since it was drawn. */
  let stale = false;

  const selected = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    return range.intersectsNode(field) ? range : null;
  };

  const refresh = () => {
    painter.scroll(0, field.scrollTop);
    const range = selected();
    if (!range) {
      drawn = null;
      lines = [];
      return painter.draw(null, false);
    }
    const next: Boundaries = [range.startContainer, range.startOffset, range.endContainer, range.endOffset];
    const same = sameBounds(drawn, next);
    if (same && !stale) return;
    drawn = next;
    stale = false;
    const rects = [...measure(field, field, range, isChip), ...chipRects(field, range)];
    lines = textLines(scrolled(rects, field.scrollTop), lines, () => keys++);
    painter.draw({ lines, bar: null }, !same);
  };

  const changed = () => {
    stale = true;
    scheduleSelectionRead();
  };
  const unwatch = watchLayout(field, () => (stale = true));
  // Typing, a rebuild and a chip being drawn can all move text under the same boundaries.
  const mutations = new MutationObserver(changed);
  mutations.observe(field, { childList: true, characterData: true, subtree: true });
  // The field is in the interface font, and a new one can rewrap it without resizing it.
  const unfont = useFonts.subscribe((state, previous) => {
    if (state.overrides.interface !== previous.overrides.interface) changed();
  });
  const onScroll = () => {
    painter.scroll(0, field.scrollTop);
    // Only what was near the view was measured.
    if (drawn) changed();
  };
  field.addEventListener("scroll", onScroll, { passive: true });

  return {
    refresh,
    copies: (e) => e.target instanceof Node && field.contains(e.target) && selected() !== null,
    blink: painter.blink,
    cuts: true,
    destroy: () => {
      unwatch();
      mutations.disconnect();
      unfont();
      field.removeEventListener("scroll", onScroll);
      painter.destroy();
    },
  };
}

/** The composer's drawn selection: a sibling over its field, whose DOM is the field's alone. */
export function ComposerSelectionLayer({ fieldRef }: { fieldRef: RefObject<HTMLElement | null> }) {
  const svgRef = useSurface((svg) => (fieldRef.current ? composerSurface(svg, fieldRef.current) : null));
  return (
    <div className="composer-selection" aria-hidden>
      <svg ref={svgRef} className="sel-layer" />
    </div>
  );
}
