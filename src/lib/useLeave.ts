import { useLayoutEffect, type RefObject } from "react";
import { leaveHost } from "./leaveHost";

/** For an animation that never ends, as with reduced motion, where it does not show at all. */
const LEAVE_MAX_MS = 600;

/**
 * Lets something that floats fade out, whatever closed it. React takes it off the page at once;
 * its element is put back, out of reach, for as long as its `is-leaving` animation runs. So nobody
 * has to keep it mounted, and what closing it leads to does not wait. What already faded where it
 * was (`is-closing`, see `Sheet`) is left alone. `when` is asked as it goes: false just lets it.
 */
export function useLeave(ref: RefObject<HTMLElement | null>, when?: () => boolean) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    return () => {
      if (when && !when()) return;
      // Off the page, an element forgets where it was, how it was placed and where it was scrolled to.
      const parent = el.parentElement;
      const fixed = getComputedStyle(el).position === "fixed";
      const scrolled = [el, ...el.querySelectorAll("*")]
        .filter((node) => node.scrollTop !== 0 || node.scrollLeft !== 0)
        .map((node) => ({ node, top: node.scrollTop, left: node.scrollLeft }));
      // It is still there now, and stays when this is only React's strict mode trying the effect.
      queueMicrotask(() => {
        if (el.isConnected || el.classList.contains("is-closing")) return;
        const host = leaveHost(parent, fixed, document.body);
        if (!host) return;
        el.inert = true;
        el.classList.add("is-leaving");
        host.append(el);
        for (const { node, top, left } of scrolled) node.scrollTo({ top, left, behavior: "instant" });
        // Not a fixed time: laying out a long one again can take longer than its animation.
        el.addEventListener("animationend", (e) => e.target === el && el.remove());
        window.setTimeout(() => el.remove(), LEAVE_MAX_MS);
      });
    };
  }, [ref]);
}
