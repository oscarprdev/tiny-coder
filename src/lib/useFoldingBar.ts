import { useLayoutEffect, type RefObject } from "react";

/** How far a bar can fold: nothing, its first pickers, those and the model. */
const FOLDS = ["0", "1", "2"];

/**
 * Folds the names of a bar's controls away, a step at a time, while they don't all fit in its width.
 * The step is its `data-fold`, for the CSS to follow. Each time it starts from the whole of it, before
 * the browser paints, so what it settles on never depends on how it was.
 */
export function useFoldingBar(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    const fit = () => {
      for (const fold of FOLDS) {
        bar.dataset.fold = fold;
        if (bar.scrollWidth <= bar.clientWidth) return;
      }
    };
    fit();
    // Its own width, and its controls': the font may change, or its size.
    const resized = new ResizeObserver(fit);
    for (const node of [bar, ...bar.children]) resized.observe(node);
    // What is picked, whose name may be out of sight, and controls that come and go.
    const changed = new MutationObserver(fit);
    changed.observe(bar, { childList: true, characterData: true, subtree: true });
    return () => {
      resized.disconnect();
      changed.disconnect();
    };
  }, [ref]);
}
