/**
 * Draws a selection into an <svg> by hand, so a drag renders nothing in React, and
 * holds the one set of document listeners every drawn selection shares.
 */

import { easeLines, easeSpan, shapePath, type LineBox, type Span } from "./selectionShape";

export interface SelectionShape {
  lines: LineBox[];
  /** The bar beside the line numbers. */
  bar: (Span & { x: number }) | null;
}

const RADIUS = 5;
const BAR_WIDTH = 2;
/** How far behind the pointer the shape trails: the time to cover most of the way. */
const SMOOTHING_MS = 35;
/** A bigger selection jumps: redrawing all of it every frame would not stay smooth. */
const MAX_EASED_LINES = 200;
const BLINK_MS = 360;
const BLINK = { duration: BLINK_MS, easing: "ease-in-out" };
/** The flash of a blink: held back, up, gone. */
const flashFrames = (property: "opacity" | "boxShadow", off: string | number, on: string | number): Keyframe[] => [
  { [property]: off },
  { [property]: off, offset: 0.25 },
  { [property]: on, offset: 0.55 },
  { [property]: off },
];

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function node<K extends keyof SVGElementTagNameMap>(tag: K, parent: SVGElement, attributes: Record<string, string> = {}) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  parent.appendChild(element);
  return element;
}

/**
 * The same blink over a whole block, for one that was copied: an inset shadow, which follows the
 * corners and every line of a wrapped inline box, and takes no room.
 */
export function blinkBlock(element: HTMLElement | null) {
  if (!element || reducedMotion()) return;
  for (const animation of element.getAnimations()) if (animation.id === "copied") animation.cancel();
  const color = getComputedStyle(element).getPropertyValue("--sel-flash");
  const shadow = (of: string) => `inset 0 0 0 100vmax ${of}`;
  element.animate(flashFrames("boxShadow", shadow("transparent"), shadow(color)), { ...BLINK, id: "copied" });
}

export function createSelectionPainter(svg: SVGSVGElement) {
  const body = node("g", svg);
  const fill = node("path", body, { class: "sel-fill" });
  const flash = node("path", body, { class: "sel-flash" });
  /** The flash of words that were cut: it keeps their shape once they are gone. */
  const ghost = node("path", body, { class: "sel-flash" });
  const gutter = node("g", svg);
  const bar = node("rect", gutter, { class: "sel-bar", width: "0", height: "0", rx: "1" });

  let target: SelectionShape | null = null;
  let lines: LineBox[] = [];
  let span: Span | null = null;
  let frame = 0;
  let last = 0;

  const paint = () => {
    const path = shapePath(lines, RADIUS);
    for (const element of [fill, flash]) element.setAttribute("d", path);
    bar.setAttribute("x", String(target?.bar?.x ?? 0));
    bar.setAttribute("y", String(span?.y1 ?? 0));
    bar.setAttribute("width", span ? String(BAR_WIDTH) : "0");
    bar.setAttribute("height", String(span ? Math.max(0, span.y2 - span.y1) : 0));
  };

  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
  };

  const snap = () => {
    stop();
    lines = target?.lines ?? [];
    span = target?.bar ?? null;
    paint();
  };

  const tick = (now: number) => {
    frame = 0;
    if (!target) return;
    const amount = 1 - Math.exp(-Math.max(16, now - last) / SMOOTHING_MS);
    last = now;
    const eased = easeLines(lines, target.lines, amount);
    lines = eased.lines;
    let settled = eased.settled;
    if (target.bar) {
      const next = easeSpan(span, target.bar, amount);
      span = next.span;
      settled = settled && next.settled;
    } else span = null;
    paint();
    if (!settled) frame = requestAnimationFrame(tick);
  };

  return {
    /** `animate` eases from what shows now; off for a redraw of the same selection (scrolling). */
    draw(shape: SelectionShape | null, animate: boolean) {
      if (!shape && !target) return;
      target = shape;
      if (!shape || !animate || shape.lines.length > MAX_EASED_LINES || reducedMotion()) return snap();
      if (frame) return;
      last = performance.now();
      tick(last);
    },
    /** Moves what is drawn with its scroller, without measuring again. The bar stays at the left edge. */
    scroll(x: number, y: number) {
      body.setAttribute("transform", `translate(${-x} ${-y})`);
      gutter.setAttribute("transform", `translate(0 ${-y})`);
    },
    /** The selected words blink once: they were copied. `leaving`: cut too, so where they were blinks. */
    blink(leaving = false) {
      if (!target || reducedMotion()) return;
      if (leaving) {
        ghost.setAttribute("d", shapePath(target.lines, RADIUS));
        ghost.animate(flashFrames("opacity", 0, 1), BLINK);
        return;
      }
      fill.animate([{ opacity: 1 }, { opacity: 0.15, offset: 0.25 }, { opacity: 1 }], BLINK);
      flash.animate(flashFrames("opacity", 0, 1), BLINK);
    },
    destroy() {
      stop();
      svg.replaceChildren();
    },
  };
}

export interface SelectionSurface {
  /** Reads its selection again and redraws if it changed. */
  refresh: () => void;
  /** Whether what this copy takes is selected here. */
  copies: (e: ClipboardEvent) => boolean;
  blink: (leaving?: boolean) => void;
  /** A cut of its selection blinks too. */
  cuts?: boolean;
}

const surfaces = new Set<SelectionSurface>();
let scheduled = 0;

/** Reads every surface in the next frame, however many changes ask for it. */
export function scheduleSelectionRead() {
  if (scheduled || surfaces.size === 0) return;
  scheduled = requestAnimationFrame(() => {
    scheduled = 0;
    for (const surface of surfaces) surface.refresh();
  });
}

function onCopy(e: ClipboardEvent) {
  for (const surface of surfaces) {
    if (!surface.copies(e)) continue;
    surface.refresh();
    surface.blink();
  }
}

/** Heard on the way down, before anything on the target takes the selected text away. */
function onCut(e: ClipboardEvent) {
  for (const surface of surfaces) {
    if (!surface.cuts || !surface.copies(e)) continue;
    surface.refresh();
    surface.blink(true);
  }
}

export function registerSelectionSurface(surface: SelectionSurface) {
  if (surfaces.size === 0) {
    document.addEventListener("selectionchange", scheduleSelectionRead);
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut, true);
  }
  surfaces.add(surface);
  return () => {
    surfaces.delete(surface);
    if (surfaces.size > 0) return;
    document.removeEventListener("selectionchange", scheduleSelectionRead);
    document.removeEventListener("copy", onCopy);
    document.removeEventListener("cut", onCut, true);
    cancelAnimationFrame(scheduled);
    scheduled = 0;
  };
}
