import { useLayoutEffect, type RefObject } from "react";

/** What stays free above the popover: the chat's topbar and the gaps around it. */
const TOP_ROOM = 60;
const MIN_HEIGHT = 120;

/** For a popover over the composer: as tall as the room above it, then it scrolls. */
export function useFitAbove(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    const composer = el?.parentElement;
    if (!el || !composer) return;
    const fit = () => {
      el.style.maxHeight = `${Math.max(MIN_HEIGHT, composer.getBoundingClientRect().top - TOP_ROOM)}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(composer);
    window.addEventListener("resize", fit);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [ref]);
}
