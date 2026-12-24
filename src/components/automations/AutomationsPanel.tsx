import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useUi, type AutomationsTab } from "../../store/ui";
import { SHOW_PANEL_ID } from "../chat/OverviewParts";
import { PanelButtons, PanelResize } from "../panel/PanelParts";
import { AutomationList } from "./AutomationList";
import { AutomationTabs } from "./AutomationTabs";
import { HistoryList } from "./HistoryList";
import { UpcomingList } from "./UpcomingList";
import { WorkflowList } from "./WorkflowList";

const HIDE_PANEL_ID = "hide-automations-panel";

const VIEWS: Record<AutomationsTab, () => ReactNode> = {
  mine: AutomationList,
  upcoming: UpcomingList,
  history: HistoryList,
  workflows: WorkflowList,
};

/** The Automations view's side panel. It slides, expands and is as wide as the thread's. */
export function AutomationsPanel() {
  const open = useUi((s) => s.automationsPanelOpen && s.mainView === "automations");
  const expanded = useUi((s) => s.automationsExpanded);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const width = useUi((s) => s.panelWidth);
  const View = VIEWS[useUi((s) => s.automationsTab)];
  const panel = useRef<HTMLElement>(null);
  useFocusAcross(panel, open);
  // What it holds mounts the first time it opens, and stays while it slides shut.
  const [seen, setSeen] = useState(open);
  if (open && !seen) setSeen(true);

  return (
    <section
      ref={panel}
      className={`panel${expanded ? " is-expanded" : ""}${open ? "" : " is-closed"}`}
      style={{ "--panel-w": `${width}px` } as CSSProperties}
      aria-label="Automations panel"
      data-focus-area
      inert={!open}
    >
      <div className="panel-inner">
        {!expanded && <PanelResize />}
        <header className="panel-topbar" data-tauri-drag-region>
          {expanded && !sidebarOpen && <div className="traffic-light-space" data-tauri-drag-region />}
          <AutomationTabs />
          <div className="flex-1" data-tauri-drag-region />
          <PanelButtons expanded={expanded} hideId={HIDE_PANEL_ID} />
        </header>
        <div className="panel-body">
          {seen && (
            <div className="panel-view automations-card">
              <View />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * Show panel goes when the panel opens, and the panel is out of reach once shut: a focus that was on
 * what goes moves to the button that takes it back. One that was elsewhere stays.
 */
function useFocusAcross(panel: RefObject<HTMLElement | null>, open: boolean) {
  const leaving = useRef(false);

  // The store tells before React draws, while the focus is still where it was.
  useEffect(
    () =>
      useUi.subscribe((now, before) => {
        if (now.automationsPanelOpen === before.automationsPanelOpen) return;
        const at = document.activeElement;
        leaving.current = before.automationsPanelOpen ? Boolean(panel.current?.contains(at)) : at?.id === SHOW_PANEL_ID;
      }),
    [panel],
  );
  useLayoutEffect(() => {
    if (!leaving.current) return;
    leaving.current = false;
    document.getElementById(open ? HIDE_PANEL_ID : SHOW_PANEL_ID)?.focus({ preventScroll: true });
  }, [open]);
}
