import { useRef } from "react";
import { CalendarClock, Clock, History, Workflow, type LucideIcon } from "lucide-react";
import { executionsOf, pastRuns, runningRun, upcomingAutomations, workflowsOf } from "../../lib/automations";
import { useKeepInView } from "../../lib/useKeepInView";
import { useAutomations } from "../../store/automations";
import { useUi, type AutomationsTab } from "../../store/ui";
import { OverviewRow } from "../chat/OverviewParts";
import { PanelTabButton } from "../panel/PanelParts";
import { HoverList } from "../ui/HoverList";
import { useMinute } from "./parts";

const TABS: { id: AutomationsTab; label: string; Icon: LucideIcon }[] = [
  { id: "mine", label: "Executions", Icon: CalendarClock },
  { id: "upcoming", label: "Upcoming", Icon: Clock },
  { id: "history", label: "History", Icon: History },
  { id: "workflows", label: "Workflows", Icon: Workflow },
];

/** The panel's tabs. */
export function AutomationTabs() {
  const tab = useUi((s) => s.automationsTab);
  const openPanel = useUi((s) => s.openAutomationsPanel);
  const running = useAutomations((s) => s.list?.some((a) => runningRun(a) !== null) ?? false);

  const tabsRef = useRef<HTMLDivElement>(null);
  useKeepInView(tabsRef, ".panel-tab.is-active", tab);

  return (
    <div className="pill-group panel-tabs automations-tabs">
      <div className="panel-tabs-scroll" role="tablist" aria-label="Automations" ref={tabsRef}>
        {TABS.map(({ id, label, Icon }) => (
          <PanelTabButton
            key={id}
            label={label}
            icon={<Icon size={15} />}
            active={tab === id}
            notice={id === "mine" && tab !== id && running ? "running" : undefined}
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
  const executions = useAutomations((s) => (s.list ? executionsOf(s.list).length : 0));
  const running = useAutomations((s) => s.list?.filter((a) => runningRun(a) !== null).length ?? 0);
  const within = useUi((s) => s.upcomingWindow);
  const now = useMinute();
  const upcoming = useAutomations((s) => (s.list ? upcomingAutomations(s.list, within, now).length : 0));
  const past = useAutomations((s) => (s.list ? pastRuns(s.list).length : 0));
  const workflows = useAutomations((s) => (s.list ? workflowsOf(s.list).length : 0));
  /** What each row says of its tab: what runs, else how many it lists. */
  const stats: Record<AutomationsTab, string | number> = {
    mine: running > 0 ? `${running} running` : executions,
    upcoming,
    history: past,
    workflows,
  };

  return (
    <aside className="overview" aria-label="Automations overview">
      <div className="overview-title">Automations</div>
      <HoverList className="overview-list">
        {TABS.map(({ id, label, Icon }) => (
          <OverviewRow key={id} Icon={Icon} label={label} on={panelOpen && tab === id} onClick={() => openPanel(id)}>
            {stats[id] !== 0 && <span className="overview-stat text-3">{stats[id]}</span>}
          </OverviewRow>
        ))}
      </HoverList>
    </aside>
  );
}
