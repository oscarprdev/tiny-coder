import { useEffect } from "react";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useUi } from "../store/ui";

/** Used while there is no composer to measure. Keep in step with `minWidth` and `minHeight` in tauri.conf.json. */
const FALLBACK_MIN_WIDTH = 960;
const MIN_HEIGHT = 600;

/** The sidebar's width plus the inset around it, as the `--sidebar-slot` rule in app.css adds them. */
function sidebarSlotWidth() {
  const style = getComputedStyle(document.documentElement);
  return parseFloat(style.getPropertyValue("--sidebar-w")) + parseFloat(style.getPropertyValue("--sidebar-inset"));
}

/**
 * Keeps the window from getting narrower than the open sidebar plus what the composer
 * needs to keep its controls and room to write in one row.
 */
export function useWindowMinWidth() {
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const composerMinWidth = useUi((s) => s.composerMinWidth);

  useEffect(() => {
    const width = composerMinWidth === null ? FALLBACK_MIN_WIDTH : Math.ceil((sidebarOpen ? sidebarSlotWidth() : 0) + composerMinWidth);
    getCurrentWindow()
      .setMinSize(new LogicalSize(width, MIN_HEIGHT))
      .catch(() => {
        // Not running inside Tauri (a plain browser tab): nothing to size.
      });
  }, [sidebarOpen, composerMinWidth]);
}
