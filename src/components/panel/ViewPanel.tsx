import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useUi, type MainView } from "../../store/ui";
import { SHOW_PANEL_ID } from "../chat/OverviewParts";
import { PanelButtons, PanelResize } from "./PanelParts";

type Opened = (ui: ReturnType<typeof useUi.getState>) => boolean;

interface ViewPanelProps {
  view: MainView;
  /** Its own open state. Keep it the same function. */
  opened: Opened;
  expanded: boolean;
  label: string;
  hideId: string;
  className?: string;
  /** At the start of its topbar. */
  head: ReactNode;
  children: ReactNode;
}

/** The side panel of a view other than the thread's. It slides, expands and is as wide as that one. */
export function ViewPanel({ view, opened, expanded, label, hideId, className, head, children }: ViewPanelProps) {
  const open = useUi((s) => opened(s) && s.mainView === view);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const width = useUi((s) => s.panelWidth);
  const panel = useRef<HTMLElement>(null);
  useFocusAcross(panel, open, opened, hideId);
  // What it holds mounts the first time it opens, and stays while it slides shut.
  const [seen, setSeen] = useState(open);
  if (open && !seen) setSeen(true);

  return (
    <section
      ref={panel}
      className={`panel${className ? ` ${className}` : ""}${expanded ? " is-expanded" : ""}${open ? "" : " is-closed"}`}
      style={{ "--panel-w": `${width}px` } as CSSProperties}
      aria-label={label}
      data-focus-area
      inert={!open}
    >
      <div className="panel-inner">
        {!expanded && <PanelResize />}
        <header className="panel-topbar" data-tauri-drag-region>
          {expanded && !sidebarOpen && <div className="traffic-light-space" data-tauri-drag-region />}
          {head}
          <div className="flex-1" data-tauri-drag-region />
          <PanelButtons expanded={expanded} hideId={hideId} />
        </header>
        <div className="panel-body">{seen && children}</div>
      </div>
    </section>
  );
}

/**
 * Show panel goes when the panel opens, and the panel is out of reach once shut: a focus that was on
 * what goes moves to the button that takes it back. One that was elsewhere stays.
 */
function useFocusAcross(panel: RefObject<HTMLElement | null>, open: boolean, opened: Opened, hideId: string) {
  const leaving = useRef(false);

  // The store tells before React draws, while the focus is still where it was.
  useEffect(
    () =>
      useUi.subscribe((now, before) => {
        if (opened(now) === opened(before)) return;
        const at = document.activeElement;
        leaving.current = opened(before) ? Boolean(panel.current?.contains(at)) : at?.id === SHOW_PANEL_ID;
      }),
    [panel, opened],
  );
  useLayoutEffect(() => {
    if (!leaving.current) return;
    leaving.current = false;
    document.getElementById(open ? hideId : SHOW_PANEL_ID)?.focus({ preventScroll: true });
  }, [open, hideId]);
}
