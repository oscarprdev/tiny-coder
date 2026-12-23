import { useLayoutEffect, useRef, type RefObject } from "react";

/** The toasts' pace. */
const FLIGHT: KeyframeAnimationOptions = { duration: 400, easing: "ease" };

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const cards = (row: HTMLElement) => row.querySelectorAll<HTMLElement>("[data-flight]");

/** A card's layout place in the row, from its bottom left: the top moves as the dock shrinks. */
interface Place {
  x: number;
  y: number;
  width: number;
  /** It is one of the stack's. */
  stacked: boolean;
}

interface Flight {
  animation: Animation;
  x: number;
  y: number;
}

/** By offsets, so a card in flight does not count as more to scroll. */
function scrolls(row: HTMLElement) {
  const list = row.querySelector<HTMLElement>(":scope > .agent-cards");
  const last = list?.lastElementChild;
  if (!list || !(last instanceof HTMLElement)) return false;
  return last.offsetTop + last.offsetHeight - list.offsetTop > list.clientHeight;
}

/** Offsets, which ignore transforms, less what its list has scrolled. */
function placeOf(card: HTMLElement, row: HTMLElement): Place {
  let x = 0;
  let y = card.offsetHeight - row.offsetHeight;
  for (let at: Element | null = card; at instanceof HTMLElement && at !== row; at = at.offsetParent) {
    x += at.offsetLeft;
    y += at.offsetTop;
  }
  for (let at = card.parentElement; at && at !== row; at = at.parentElement) y -= at.scrollTop;
  return { x, y, width: card.offsetWidth, stacked: card.hasAttribute("data-stacked") };
}

/**
 * Makes each `data-flight` card of the row be seen moving when a commit gives it another place,
 * also when it becomes another element, as one that joins the stack does. FLIP on `translate`,
 * which adds to the `transform` that stacks them.
 */
export function useCardFlight(ref: RefObject<HTMLElement | null>) {
  const places = useRef(new Map<string, Place>());
  const flights = useRef(new Map<string, Flight>());

  const record = (row: HTMLElement) => {
    places.current = new Map([...cards(row)].map((card) => [card.dataset.flight!, placeOf(card, row)]));
  };

  // After every commit: any of them may have moved a card.
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const before = places.current;
    record(row);
    if (reducedMotion()) return;
    const clipped = scrolls(row);
    const flying = () => [...flights.current.values()].some((f) => f.animation.playState === "running");
    const land = () => {
      if (!flying()) row.removeAttribute("data-flying");
    };
    for (const card of cards(row)) {
      const id = card.dataset.flight!;
      const old = before.get(id);
      const now = places.current.get(id)!;
      if (!old) continue;
      const arriving = now.stacked && !old.stacked;
      let x = old.x - now.x;
      let y = old.y - now.y;
      if (!arriving && x === 0 && y === 0) continue;
      // Turned midway, it starts from where it is painted. The eased progress tells where that is,
      // even when the card flying is no longer on the page.
      const flight = flights.current.get(id);
      const progress = flight?.animation.effect?.getComputedTiming().progress;
      if (flight && progress != null) {
        x += flight.x * (1 - progress);
        y += flight.y * (1 - progress);
      }
      flight?.animation.cancel();
      const from: Keyframe = { translate: `${x}px ${y}px` };
      const to: Keyframe = { translate: "0px 0px" };
      if (arriving) {
        Object.assign(from, { width: `${old.width}px`, transform: "none" });
        Object.assign(to, { width: `${now.width}px`, transform: card.style.transform });
        // Read for most of the way, gone as it goes under.
        card.firstElementChild?.animate([{ opacity: 1 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }], FLIGHT);
      }
      const animation = card.animate([from, to], FLIGHT);
      // Rejected when cancelled, which ends it too.
      void animation.finished.then(land, land);
      flights.current.set(id, { animation, x, y });
    }
    // A list that does scroll keeps its clip, and with it where it was scrolled to.
    row.toggleAttribute("data-flying", !clipped && flying());
  });

  // What moves the cards without a commit must not be taken for a move at the next one.
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const keep = () => record(row);
    const observer = new ResizeObserver(keep);
    observer.observe(row);
    row.addEventListener("scroll", keep, { capture: true, passive: true });
    return () => {
      row.removeAttribute("data-flying");
      observer.disconnect();
      row.removeEventListener("scroll", keep, { capture: true });
    };
  }, [ref]);
}
