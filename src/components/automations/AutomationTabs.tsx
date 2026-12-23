import { CalendarClock, CirclePlay, type LucideIcon } from "lucide-react";
import { runningRun } from "../../lib/automations";
import { useAutomations } from "../../store/automations";
import { useUi, type AutomationsTab } from "../../store/ui";
import { OverviewRow } from "../chat/OverviewParts";
import { PanelTabButton } from "../panel/PanelParts";
import { HoverList } from "../ui/HoverList";

const TABS: { id: AutomationsTab; label: string; Icon: LucideIcon }[] = [
  { id: "mine", label: "My automations", Icon: CalendarClock },
  { id: "running", label: "Running", Icon: CirclePlay },
];

const useRunningCount = () => useAutomations((s) => s.list?.filter((a) => runningRun(a) !== null).length ?? 0);

/** The panel's tabs. */
export function AutomationTabs() {
  const tab = useUi((s) => s.automationsTab);
  const openPanel = useUi((s) => s.openAutomationsPanel);
  const running = useRunningCount();

  return (
    <div className="pill-group panel-tabs">
      <div className="panel-tabs-scroll" role="tablist" aria-label="Automations">
        {TABS.map(({ id, label, Icon }) => (
          <PanelTabButton
            key={id}
            label={label}
            icon={<Icon size={15} />}
            count={id === "running" ? running : 0}
            active={tab === id}
            onClick={() => openPanel(id)}
          />
        ))}
        <span className="tab-indicator" aria-hidden />
      </div>
    </div>
  );
}

/** The column beside the view, as the thread's: each row opens the panel on its tab. */
export function AutomationsOverview() {
  const panelOpen = useUi((s) => s.automationsPanelOpen);
  const tab = useUi((s) => s.automationsTab);
  const openPanel = useUi((s) => s.openAutomationsPanel);
  const counts: Record<AutomationsTab, number> = {
    mine: useAutomations((s) => s.list?.length ?? 0),
    running: useRunningCount(),
  };

  return (
    <aside className="overview" aria-label="Automations overview">
      <div className="overview-title">Automations</div>
      <HoverList className="overview-list">
        {TABS.map(({ id, label, Icon }) => (
          <OverviewRow key={id} Icon={Icon} label={label} on={panelOpen && tab === id} onClick={() => openPanel(id)}>
            {counts[id] > 0 && <span className="overview-stat text-3">{counts[id]}</span>}
          </OverviewRow>
        ))}
      </HoverList>
    </aside>
  );
}
