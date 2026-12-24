import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { hasMoreAbove, hasMoreBelow, hasPassedTop } from "./scrollFade";

interface FadeOptions {
  /** The scroller's top padding, as the CSS has it. Given, the top fades too: it takes `.fade-top`. */
  top?: number;
  /** What fills it, for changes that move no element (a textarea's text). */
  content?: unknown;
  /**
   * The boxes in it whose head sticks to its top, which a top fade of the scroller would take along.
   * Each is marked `data-above` while it starts above the view, so its head can cast the fade.
   */
  boxes?: string;
  /** It scrolls sideways: above is then to the left and below to the right. It takes `.fade-x` too. */
  sideways?: boolean;
}

/** Follows a scroller and says which ways its content goes on, for the `.scroll-fade` class. */
export function useScrollFades(ref: RefObject<HTMLElement | null>, padding: number, { top, content, boxes, sideways }: FadeOptions = {}) {
  const [below, setBelow] = useState(false);
  const [above, setAbove] = useState(false);
  const read = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const at = sideways ? { scrollTop: el.scrollLeft, clientHeight: el.clientWidth, scrollHeight: el.scrollWidth } : el;
    setBelow(hasMoreBelow(at, padding));
    if (top !== undefined) setAbove(hasMoreAbove(at, top));
    if (boxes) {
      const viewTop = el.getBoundingClientRect().top;
      for (const box of el.querySelectorAll(boxes)) box.toggleAttribute("data-above", hasPassedTop(box.getBoundingClientRect(), viewTop));
    }
  }, [ref, padding, top, boxes, sideways]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Its own size, its children's (they may grow with nothing added), and rows coming and going.
    const resized = new ResizeObserver(read);
    const watch = () => [el, ...el.children].forEach((node) => resized.observe(node));
    watch();
    const changed = new MutationObserver(() => {
      watch();
      read();
    });
    changed.observe(el, { childList: true, subtree: true });
    el.addEventListener("scroll", read, { passive: true });
    return () => {
      resized.disconnect();
      changed.disconnect();
      el.removeEventListener("scroll", read);
    };
  }, [ref, read]);

  useLayoutEffect(read, [read, content]);

  return { above, below };
}

/** `useScrollFades` for the usual scroller, which only says that there is more below. */
export function useScrollFade(ref: RefObject<HTMLElement | null>, padding: number, content?: unknown) {
  return useScrollFades(ref, padding, { content }).below;
}
