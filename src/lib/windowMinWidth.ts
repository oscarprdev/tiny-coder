import { useEffect } from "react";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useUi } from "../store/ui";

/** Used while there is no composer to measure. Keep in step with `minWidth` and `minHeight` in tauri.conf.json. */
const FALLBACK_MIN_WIDTH = 960;
const MIN_HEIGHT = 600;
const SETTLE_MS = 100;

const cssPx = (name: string) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));

/** The sidebar's width plus the inset around it, as the `--sidebar-slot` rule in app.css adds them. */
const sidebarSlotWidth = () => cssPx("--sidebar-w") + cssPx("--sidebar-inset");

/**
 * Keeps the window from getting narrower than the open sidebar, the open overview column
 * (it shares the chat's width with the composer) and the stacked composer, whose text sits
 * on the top row once there is no room beside the controls.
 */
export function useWindowMinWidth() {
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const sidebarWidth = useUi((s) => s.sidebarWidth);
  const overviewOpen = useUi((s) => s.overviewOpen);
  const composerMinWidth = useUi((s) => s.composerMinWidth);

  useEffect(() => {
    // Once the drag of an edge settles, not for every pixel of it.
    const timer = window.setTimeout(() => {
      const sides = (sidebarOpen ? sidebarSlotWidth() : 0) + (overviewOpen ? cssPx("--overview-w") : 0);
      const width = composerMinWidth === null ? FALLBACK_MIN_WIDTH : Math.ceil(sides + composerMinWidth);
      getCurrentWindow()
        .setMinSize(new LogicalSize(width, MIN_HEIGHT))
        .catch(() => {
          // Not running inside Tauri (a plain browser tab): nothing to size.
        });
    }, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [sidebarOpen, sidebarWidth, overviewOpen, composerMinWidth]);
}
