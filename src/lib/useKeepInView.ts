import { useEffect, type RefObject } from "react";

function reveal(strip: HTMLElement | null, selector: string, edge: number, behavior: ScrollBehavior) {
  const item = strip?.querySelector<HTMLElement>(selector);
  if (!strip || !item) return;
  const start = item.offsetLeft - edge;
  const end = item.offsetLeft + item.offsetWidth + edge;
  if (start < strip.scrollLeft) strip.scrollTo({ left: start, behavior });
  else if (end > strip.scrollLeft + strip.clientWidth) strip.scrollTo({ left: end - strip.clientWidth, behavior });
}

/**
 * Keeps the item of a strip that `selector` finds in view when another is picked and when the strip
 * gets narrower. It scrolls the strip only, never an ancestor. The strip has to be positioned. `edge`
 * is the room kept beside the item: the strip's own padding, or its fade.
 */
export function useKeepInView(ref: RefObject<HTMLElement | null>, selector: string, picked: unknown, edge = 2) {
  useEffect(() => {
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    reveal(ref.current, selector, edge, calm ? "auto" : "smooth");
  }, [ref, selector, picked, edge]);

  useEffect(() => {
    const strip = ref.current;
    if (!strip) return;
    const resized = new ResizeObserver(() => reveal(strip, selector, edge, "auto"));
    resized.observe(strip);
    return () => resized.disconnect();
  }, [ref, selector, edge]);
}
