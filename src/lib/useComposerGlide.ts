import { type RefObject, useLayoutEffect, useRef } from "react";

/** Slow at both ends (`--ease-draw`), and long enough to be followed by eye. */
const GLIDE: KeyframeAnimationOptions = { duration: 520, easing: "cubic-bezier(0.45, 0.05, 0.25, 1)" };
/** The first messages come in one after the other while the composer is on its way. */
const APPEAR_MS = 320;
const APPEAR_DELAY_MS = 120;
const APPEAR_STAGGER_MS = 140;

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface Glide {
  /** What holds the composer. */
  slot: RefObject<HTMLElement | null>;
  /** The scroll area above it. It fills what the composer leaves, so any move of one resizes the other. */
  scroll: RefObject<HTMLElement | null>;
  centered: boolean;
  /** What is on screen. The composer only glides while it stays the same: another thread just shows. */
  view: string;
}

/**
 * Moves the composer between the middle of an empty thread and the bottom of one with messages.
 * The layout changes at once and only a transform is animated, so nothing is laid out per frame.
 */
export function useComposerGlide({ slot, scroll, centered, view }: Glide) {
  /** Where the composer was last painted: once the layout changed it can't be asked any more. */
  const top = useRef(0);
  const last = useRef({ centered, view });

  useLayoutEffect(() => {
    const before = last.current;
    last.current = { centered, view };
    const el = slot.current;
    if (!el || before.view !== view || before.centered === centered || reducedMotion()) return;
    // Turned back halfway, it starts from where it is.
    const moving = new DOMMatrix(getComputedStyle(el).transform).m42;
    const from = top.current + moving - el.offsetTop;
    el.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], GLIDE);
    if (centered) return;
    [...(scroll.current?.firstElementChild?.children ?? [])].forEach((message, i) =>
      message.animate(
        [
          { opacity: 0, transform: "translateY(12px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: APPEAR_MS, delay: APPEAR_DELAY_MS + i * APPEAR_STAGGER_MS, easing: "ease-out", fill: "backwards" },
      ),
    );
  }, [slot, scroll, centered, view]);

  // Reported after layout and before paint, so `top` is always what is on screen.
  useLayoutEffect(() => {
    const area = scroll.current;
    if (!area) return;
    const observer = new ResizeObserver(() => {
      if (slot.current) top.current = slot.current.offsetTop;
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, [slot, scroll]);
}
