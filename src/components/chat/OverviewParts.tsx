// The column beside the middle of the window and its button: the thread's and the Automations view's.
import type { ReactNode } from "react";
import { List, PanelRight, type LucideIcon } from "lucide-react";
import { useShortcutLabel } from "../../store/shortcuts";
import { useUi } from "../../store/ui";
import { IconButton } from "../ui/IconButton";
import { useTooltip } from "../ui/Tooltip";

/** For the focus to come back to it from a panel that shuts. */
export const SHOW_PANEL_ID = "show-panel";

/** At the end of a view's topbar. `panelOpen` is the view's own panel. */
export function OverviewButtons({ panelOpen }: { panelOpen: boolean }) {
  const overviewOpen = useUi((s) => s.overviewOpen);
  const toggleOverview = useUi((s) => s.toggleOverview);
  const togglePanel = useUi((s) => s.togglePanel);
  const panelKey = useShortcutLabel("togglePanel");

  return (
    <div className="pill-group">
      <IconButton label="Overview" active={overviewOpen} onClick={toggleOverview}>
        <List size={16} />
      </IconButton>
      {!panelOpen && (
        <IconButton id={SHOW_PANEL_ID} label="Show panel" shortcut={panelKey} onClick={togglePanel}>
          <PanelRight size={16} />
        </IconButton>
      )}
    </div>
  );
}

/** Slides the column shut and leaves it mounted. */
export function OverviewSlot({ children }: { children: ReactNode }) {
  const open = useUi((s) => s.overviewOpen);
  return (
    <div className={`overview-slot${open ? "" : " is-collapsed"}`} inert={!open}>
      {children}
    </div>
  );
}

interface OverviewRowProps {
  Icon: LucideIcon;
  label: string;
  /** The panel shows it now. */
  on: boolean;
  /** Named in a tooltip. */
  shortcut?: string;
  /** Turns the row off and says why. */
  disabledReason?: string;
  onClick: () => void;
  /** Its numbers, at the end of the row. */
  children?: ReactNode;
}

/** A jump into the side panel. */
export function OverviewRow({ Icon, label, on, shortcut, disabledReason, onClick, children }: OverviewRowProps) {
  const tip = useTooltip(label, shortcut);
  const tipped = Boolean(shortcut) && !disabledReason;
  return (
    <>
      <button
        type="button"
        className={`overview-row hover-item${on ? " is-on" : ""}`}
        disabled={Boolean(disabledReason)}
        title={disabledReason}
        onClick={onClick}
        {...(tipped ? tip.handlers : {})}
      >
        <Icon size={15} />
        <span>{label}</span>
        {children}
      </button>
      {tipped && tip.tooltip}
    </>
  );
}
