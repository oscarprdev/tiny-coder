import { useEffect } from "react";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useUi } from "../store/ui";
import { useActiveRoot } from "../store/workspace";
import { windowMinWidth, WORKSPACE_MIN } from "./layoutWidth";

/** Keep in step with `minHeight` in tauri.conf.json. */
const MIN_HEIGHT = 600;
const SETTLE_MS = 100;

const cssPx = (name: string) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));

/** The sidebar's width plus the inset around it, as the `--sidebar-slot` rule in app.css adds them. */
const sidebarSlotWidth = () => cssPx("--sidebar-w") + cssPx("--sidebar-inset");

/**
 * Keeps the window from getting narrower than the open sidebar, the open overview column
 * (it shares the chat's width with the composer), the stacked composer, whose text sits
 * on the top row once there is no room beside the controls, and the side panel while it shows.
 * The Automations view has the same column, a fixed width instead of the composer's, and its own panel.
 * So has the Bots view.
 */
export function useWindowMinWidth() {
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const sidebarWidth = useUi((s) => s.sidebarWidth);
  const overviewOpen = useUi((s) => s.overviewOpen);
  const composerMinWidth = useUi((s) => s.composerMinWidth);
  const panelOpen = useUi((s) => s.panelOpen);
  const view = useUi((s) => s.mainView);
  const automationsPanelOpen = useUi((s) => s.automationsPanelOpen);
  const botsPanelOpen = useUi((s) => s.botsPanelOpen);
  // The thread's panel only shows with a folder to work on (see `RightPanel`).
  const hasRoot = useActiveRoot() !== null;
  const panelShown = { automations: automationsPanelOpen, bots: botsPanelOpen, thread: hasRoot && panelOpen }[view];

  useEffect(() => {
    // Once the drag of an edge settles, not for every pixel of it.
    const timer = window.setTimeout(() => {
      const width = windowMinWidth({
        sidebar: sidebarOpen ? sidebarSlotWidth() : 0,
        overview: overviewOpen ? cssPx("--overview-w") : 0,
        composer: view === "thread" ? composerMinWidth : WORKSPACE_MIN,
        panelShown,
        screen: window.screen.availWidth,
      });
      getCurrentWindow()
        .setMinSize(new LogicalSize(width, MIN_HEIGHT))
        .catch(() => {
          // Not running inside Tauri (a plain browser tab): nothing to size.
        });
    }, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [sidebarOpen, sidebarWidth, overviewOpen, composerMinWidth, panelShown, view]);
}
