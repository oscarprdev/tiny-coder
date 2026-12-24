import { useLayoutEffect, type RefObject } from "react";
import { floatingBox } from "./floatingBox";

/** What stays free above the popover: the chat's topbar and the gaps around it. */
const TOP_ROOM = 60;
const MIN_HEIGHT = 120;

const px = (value: number | null) => (value === null ? "auto" : `${value}px`);

/**
 * For a popover of a composer: as tall as the room it has, then it scrolls. It is over the composer,
 * its parent; with `anchor`, the composer, it is fixed on the page instead, under or over that.
 */
export function useFitAbove(ref: RefObject<HTMLElement | null>, anchor?: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    const composer = anchor ? anchor.current : el?.parentElement;
    if (!el || !composer) return;
    const fit = () => {
      const rect = composer.getBoundingClientRect();
      if (!anchor) {
        el.style.maxHeight = `${Math.max(MIN_HEIGHT, rect.top - TOP_ROOM)}px`;
        return;
      }
      const { left, width, maxHeight, top, bottom } = floatingBox(rect, window.innerHeight);
      Object.assign(el.style, { left: px(left), width: px(width), right: "auto", top: px(top), bottom: px(bottom), maxHeight: px(maxHeight) });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(composer);
    window.addEventListener("resize", fit);
    // Fixed, it follows the composer as what holds it scrolls, or slides without resizing it.
    if (anchor) {
      window.addEventListener("scroll", fit, true);
      window.addEventListener("transitionend", fit, true);
    }
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
      window.removeEventListener("scroll", fit, true);
      window.removeEventListener("transitionend", fit, true);
    };
  }, [ref, anchor]);
}
