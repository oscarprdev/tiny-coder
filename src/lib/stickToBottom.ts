/** This close to the end counts as being at the end. */
const NEAR = 40;
/** How long after a wheel or key press an upward scroll still counts as the user's. */
const INPUT_MS = 250;
const UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);

/**
 * Keeps a scroller at the end of its content while the user is there. It watches sizes, not
 * data: a fold opening or closing, a reply streaming, the composer growing and the window
 * resizing all move the end. Scrolling up lets go; coming back to the end takes hold again.
 *
 * `scroller` and `content` are React ref callbacks: they return their own cleanup.
 */
export function stickToBottom() {
  let view: HTMLElement | null = null;
  let stuck = true;
  /** Where the view was and how big it and its content were, when last looked at. */
  let top = 0;
  let size = "";
  let held = false;
  let inputAt = -Infinity;

  const sizeOf = (el: HTMLElement) => `${el.scrollHeight}:${el.clientHeight}`;
  const distance = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight;
  const remember = (el: HTMLElement) => {
    top = el.scrollTop;
    size = sizeOf(el);
  };
  /** Higher than last seen and not at the end: a shrinking layout clamps to the end instead. */
  const wentUp = (el: HTMLElement) => el.scrollTop < top && distance(el) > 1;
  const usingInput = () => held || performance.now() - inputAt < INPUT_MS;

  const pin = () => {
    if (!view) return;
    if (stuck) view.scrollTop = view.scrollHeight;
    remember(view);
  };
  const onResize = () => {
    // The scroll event of the user's move may not have run yet: do not undo it.
    if (view && wentUp(view) && usingInput()) stuck = false;
    pin();
  };
  const observer = new ResizeObserver(onResize);

  const onScroll = () => {
    if (!view) return;
    if (wentUp(view)) {
      // Only the user's move lets go: one right after an input, or a scrollbar drag, which
      // gives no input event but happens while nothing resizes.
      if (usingInput() || sizeOf(view) === size) stuck = false;
    } else if (distance(view) <= 1 || (view.scrollTop >= top && distance(view) <= NEAR)) {
      stuck = true;
    }
    remember(view);
  };
  const onWheel = (e: WheelEvent) => {
    if (e.deltaY < 0) inputAt = performance.now();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (UP_KEYS.has(e.key)) inputAt = performance.now();
  };
  const onPointerDown = () => (held = true);
  const release = () => (held = false);

  return {
    scroller(el: HTMLElement | null) {
      if (!el) return undefined;
      view = el;
      el.addEventListener("scroll", onScroll, { passive: true });
      el.addEventListener("wheel", onWheel, { passive: true });
      el.addEventListener("keydown", onKeyDown);
      el.addEventListener("pointerdown", onPointerDown);
      window.addEventListener("pointerup", release);
      window.addEventListener("pointercancel", release);
      observer.observe(el);
      return () => {
        observer.unobserve(el);
        el.removeEventListener("scroll", onScroll);
        el.removeEventListener("wheel", onWheel);
        el.removeEventListener("keydown", onKeyDown);
        el.removeEventListener("pointerdown", onPointerDown);
        window.removeEventListener("pointerup", release);
        window.removeEventListener("pointercancel", release);
        view = null;
      };
    },
    content(el: HTMLElement | null) {
      if (!el) return undefined;
      observer.observe(el);
      return () => observer.unobserve(el);
    },
    /** Goes to the end and stays there, wherever the user was. */
    toEnd() {
      stuck = true;
      pin();
    },
  };
}
