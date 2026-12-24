import { flushSync } from "react-dom";

const TIMING: KeyframeAnimationOptions = { duration: 320, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" };

/** What is marked `data-morph="<part>"` in `root`, which can be the box itself. */
function find(root: HTMLElement, part: "box" | "icon" | "title") {
  const selector = `[data-morph="${part}"]`;
  return root.matches(selector) ? root : root.querySelector<HTMLElement>(selector);
}

/**
 * Runs `update` and grows `from` into what `to` finds afterwards: its box from the card's, and its
 * icon and title from where the card had them. Not the browser's view transitions, which draw
 * pictures over the page: here the island stays above the window, and all that moves is live.
 *
 * The new element is only clipped, never stretched. What it says at the edges (border, shadow) is
 * drawn meanwhile by a frame behind it. It is marked `data-morphed`, so that it does not play its
 * own entrance too, and `is-morphing` while the rest of what it holds fades in (app.css).
 */
export function morph(from: HTMLElement | null, to: () => HTMLElement | null, update: () => void) {
  if (!from || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return update();
  const rectOf = (part: "icon" | "title") => find(from, part)?.getBoundingClientRect();
  const start = from.getBoundingClientRect();
  const parts = { icon: rectOf("icon"), title: rectOf("title") };
  const { backgroundColor, borderRadius } = getComputedStyle(from);

  flushSync(update);
  const target = to();
  if (!target?.parentElement) return;
  // It stays marked: unmarked, its entrance would play then.
  target.dataset.morphed = "";
  const end = target.getBoundingClientRect();
  const radius = getComputedStyle(target).borderRadius;
  const top = start.top - end.top;

  // Read before anything moves.
  const moves = (["icon", "title"] as const).map((part) => {
    const el = find(target, part);
    const a = parts[part];
    const b = el?.getBoundingClientRect();
    if (!el || !a || !b?.height) return { el, frames: [{ opacity: 0 }, {}] };
    // Less what its header moves (below).
    const by = `translate(${a.left - b.left}px, ${a.top - b.top - top}px) scale(${a.height / b.height})`;
    return { el, frames: [{ transform: by, transformOrigin: "0 0" }, { transform: "none", transformOrigin: "0 0" }] };
  });

  const frame = document.createElement("div");
  frame.className = "morph-frame";
  target.before(frame);
  // From wherever `fixed` starts: an ancestor that moves is where it is measured from.
  const origin = frame.getBoundingClientRect();
  const place = (rect: DOMRect, borderRadius: string) => ({
    left: `${rect.left - origin.left}px`,
    top: `${rect.top - origin.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    borderRadius,
  });
  frame.animate([place(start, borderRadius), place(end, radius)], { ...TIMING, fill: "both" });

  // One pixel less all round, where the frame's border shows.
  const inset = [top, end.right - start.right, end.bottom - start.bottom, start.left - end.left]
    .map((side) => `${side + 1}px`)
    .join(" ");
  const growth = target.animate(
    [{ clipPath: `inset(${inset} round ${borderRadius})`, backgroundColor }, { clipPath: `inset(1px round ${radius})` }],
    TIMING,
  );
  // What it holds hangs from its top edge.
  for (const child of target.children) child.animate([{ transform: `translateY(${top}px)` }, { transform: "none" }], TIMING);
  for (const { el, frames } of moves) el?.animate(frames, TIMING);
  // It became the window: the card shows again once that has left its place.
  from.animate([{ opacity: 0 }, { opacity: 0, offset: 0.7 }, {}], TIMING);

  target.classList.add("is-morphing");
  const done = () => {
    frame.remove();
    target.classList.remove("is-morphing");
  };
  void growth.finished.then(done, done);
}
