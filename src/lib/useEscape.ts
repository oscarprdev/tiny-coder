import { useEffect, useRef } from "react";

/** What Esc closes, the last one opened on top. */
const layers: { current: () => void }[] = [];

function onKey(e: KeyboardEvent) {
  const top = layers[layers.length - 1];
  if (e.key !== "Escape" || e.isComposing || !top) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  top.current();
}

/**
 * Runs on Esc while the component is mounted (and `active`), unless something opened above it:
 * a menu over a dialog closes first, and the dialog stays.
 */
export function useEscape(onEscape: () => void, active = true) {
  const handler = useRef(onEscape);
  useEffect(() => {
    handler.current = onEscape;
  });

  useEffect(() => {
    if (!active) return;
    // Captured on the window, so it runs before whatever has focus.
    if (layers.length === 0) window.addEventListener("keydown", onKey, true);
    layers.push(handler);
    return () => {
      layers.splice(layers.indexOf(handler), 1);
      if (layers.length === 0) window.removeEventListener("keydown", onKey, true);
    };
  }, [active]);
}
