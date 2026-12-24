import { CalendarClock } from "lucide-react";
import { upcomingAutomations, type UpcomingWindow } from "../../lib/automations";
import { useAutomations } from "../../store/automations";
import { useUi } from "../../store/ui";
import { Segmented } from "../ui/Segmented";
import { AutomationRow } from "./AutomationRow";
import { AutomationRows } from "./AutomationRows";
import { STATES, useMinute, useScheduledRow } from "./parts";

const WINDOWS: { id: UpcomingWindow; label: string }[] = [
  { id: "day", label: "24 hours" },
  { id: "week", label: "7 days" },
  { id: "month", label: "30 days" },
];

/** Those that run within the window picked, soonest first. */
export function UpcomingList() {
  const list = useAutomations((s) => s.list);
  const within = useUi((s) => s.upcomingWindow);
  const setWithin = useUi((s) => s.setUpcomingWindow);
  const now = useMinute();
  const row = useScheduledRow(now);
  const shown = upcomingAutomations(list ?? [], within, now);

  return (
    <AutomationRows
      toolbar={!!list?.length && <Segmented label="Within" options={WINDOWS} value={within} onChange={setWithin} />}
      empty={
        <div className="panel-empty">
          <CalendarClock size={22} className="text-3" />
          <p>Nothing in the next {WINDOWS.find((w) => w.id === within)?.label}</p>
          {list?.some((a) => a.paused) && <p className="text-3">Drafts aren't scheduled.</p>}
        </div>
      }
    >
      {shown.map((automation) => (
        <AutomationRow key={automation.id} automation={automation} mark={STATES.scheduled} {...row(automation)} />
      ))}
    </AutomationRows>
  );
}
