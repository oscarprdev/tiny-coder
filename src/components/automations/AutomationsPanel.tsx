import { type ReactNode } from "react";
import { useUi, type AutomationsTab } from "../../store/ui";
import { ViewPanel } from "../panel/ViewPanel";
import { AutomationList } from "./AutomationList";
import { AutomationTabs } from "./AutomationTabs";
import { HistoryList } from "./HistoryList";
import { UpcomingList } from "./UpcomingList";

const VIEWS: Record<AutomationsTab, () => ReactNode> = { mine: AutomationList, upcoming: UpcomingList, history: HistoryList };

const opened = (s: ReturnType<typeof useUi.getState>) => s.automationsPanelOpen;

/** The Automations view's side panel. */
export function AutomationsPanel() {
  const expanded = useUi((s) => s.automationsExpanded);
  const View = VIEWS[useUi((s) => s.automationsTab)];

  return (
    <ViewPanel
      view="automations"
      opened={opened}
      expanded={expanded}
      label="Automations panel"
      hideId="hide-automations-panel"
      head={<AutomationTabs />}
    >
      <div className="panel-view automations-card">
        <View />
      </div>
    </ViewPanel>
  );
}
