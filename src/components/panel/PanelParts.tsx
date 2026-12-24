// What the side panels share: the thread's and the Automations view's.
import { useRef, type ReactNode } from "react";
import { Maximize2, Minimize2, PanelRight } from "lucide-react";
import { useShortcutLabel } from "../../store/shortcuts";
import { useUi } from "../../store/ui";
import { IconButton } from "../ui/IconButton";
import { useTooltip } from "../ui/Tooltip";

interface PanelTabButtonProps {
  label: string;
  icon: ReactNode;
  active: boolean;
  /** Beside the label, when there is any. */
  count?: number;
  shortcut?: string;
  /** Puts a dot on the tab; a screen reader hears these words after the label. */
  notice?: string;
  /** Turns the tab off and says why. */
  disabledReason?: string;
  onClick: () => void;
}

/** The tooltip names the tab's shortcut. A disabled tab says why instead. */
export function PanelTabButton({ label, icon, active, count = 0, shortcut, notice, disabledReason, onClick }: PanelTabButtonProps) {
  const tip = useTooltip(label, shortcut);
  const tipped = Boolean(shortcut) && !disabledReason;
  return (
    <>
      <button
        type="button"
        role="tab"
        aria-selected={active}
        aria-label={notice && `${label}, ${notice}`}
        className={`panel-tab${active ? " is-active" : ""}`}
        disabled={Boolean(disabledReason)}
        title={disabledReason}
        onClick={onClick}
        {...(tipped ? tip.handlers : {})}
      >
        {icon}
        <span>{label}</span>
        {count > 0 && <span className="panel-tab-count">{count}</span>}
        {notice && <span className="panel-tab-dot" aria-hidden />}
      </button>
      {tipped && tip.tooltip}
    </>
  );
}

/** At the end of the panel's topbar. They act on the panel of the view on screen. */
export function PanelButtons({ expanded, hideId }: { expanded: boolean; hideId?: string }) {
  const togglePanel = useUi((s) => s.togglePanel);
  const toggleExpanded = useUi((s) => s.toggleExpanded);
  const panelKey = useShortcutLabel("togglePanel");

  return (
    <div className="pill-group">
      <IconButton label={expanded ? "Shrink" : "Expand"} onClick={toggleExpanded}>
        {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
      </IconButton>
      <IconButton id={hideId} label="Hide panel" shortcut={panelKey} onClick={togglePanel}>
        <PanelRight size={16} />
      </IconButton>
    </div>
  );
}

/** The panel's left edge, which drags its width. Both panels have the same. */
export function PanelResize() {
  const setPanelWidth = useUi((s) => s.setPanelWidth);
  const dragging = useRef(false);

  return (
    <div
      className="panel-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize side panel"
      onPointerDown={(e) => {
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        document.body.classList.add("is-resizing");
      }}
      onPointerMove={(e) => {
        if (dragging.current) setPanelWidth(window.innerWidth - e.clientX);
      }}
      onPointerUp={(e) => {
        dragging.current = false;
        e.currentTarget.releasePointerCapture(e.pointerId);
        document.body.classList.remove("is-resizing");
      }}
    />
  );
}
