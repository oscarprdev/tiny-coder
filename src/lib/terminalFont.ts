import type { Terminal } from "@xterm/xterm";

/** The family list xterm takes: the computed token, with its `var()`s already filled in. */
export const terminalFont = () =>
  getComputedStyle(document.documentElement).getPropertyValue("--terminal-font").trim() || "monospace";

/**
 * Opens a terminal so that it can size its cells with any installed font. xterm measures them on an
 * `OffscreenCanvas`, where WKWebView hides user-installed fonts although the text draws with them,
 * so cells would take the fallback's width. A canvas of the document sees them, so while opening,
 * xterm gets one. Returns what removes it.
 */
export function openMeasurable(term: Terminal, host: HTMLElement): () => void {
  const canvas = document.createElement("canvas");
  canvas.hidden = true;
  document.body.appendChild(canvas);
  const offscreen = window.OffscreenCanvas;
  // `new` returns the object a constructor function returns.
  window.OffscreenCanvas = function () {
    return canvas;
  } as unknown as typeof OffscreenCanvas;
  try {
    term.open(host);
  } finally {
    window.OffscreenCanvas = offscreen;
  }
  return () => canvas.remove();
}
