import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { hasMoreBelow } from "./scrollFade";

/**
 * Follows a scroller and says whether its content goes on below, for the `.scroll-fade` class.
 * `content` is what fills it, for changes that move no element (a textarea's text).
 */
export function useScrollFade(ref: RefObject<HTMLElement | null>, padding: number, content?: unknown) {
  const [more, setMore] = useState(false);
  const read = useCallback(() => {
    if (ref.current) setMore(hasMoreBelow(ref.current, padding));
  }, [ref, padding]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Its own size, and rows coming and going inside it.
    const resized = new ResizeObserver(read);
    resized.observe(el);
    const changed = new MutationObserver(read);
    changed.observe(el, { childList: true, subtree: true });
    el.addEventListener("scroll", read, { passive: true });
    return () => {
      resized.disconnect();
      changed.disconnect();
      el.removeEventListener("scroll", read);
    };
  }, [ref, read]);

  useLayoutEffect(read, [read, content]);

  return more;
}
