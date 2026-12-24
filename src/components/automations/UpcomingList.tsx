import { CalendarClock } from "lucide-react";
import { upcomingAutomations, type UpcomingWindow } from "../../lib/automations";
import { useAutomations } from "../../store/automations";
import { useUi } from "../../store/ui";
import { FadeScroll } from "../ui/FadeScroll";
import { Segmented } from "../ui/Segmented";
import { AutomationRows, usePendingList } from "./AutomationList";
import { useMinute } from "./parts";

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
  const expanded = useUi((s) => s.automationsExpanded);
  const pending = usePendingList(expanded);
  const now = useMinute();
  const shown = upcomingAutomations(list ?? [], within, now);

  const content = () => {
    if (pending) return pending;
    if (shown.length === 0) {
      return (
        <div className="panel-empty">
          <CalendarClock size={22} className="text-3" />
          <p>Nothing in the next {WINDOWS.find((w) => w.id === within)?.label}</p>
          {list?.some((a) => a.paused) && <p className="text-3">Drafts aren't scheduled.</p>}
        </div>
      );
    }
    return <AutomationRows automations={shown} now={now} upcoming />;
  };

  return (
    <>
      {!!list?.length && (
        <div className="automations-toolbar">
          <Segmented label="Within" options={WINDOWS} value={within} onChange={setWithin} />
        </div>
      )}
      <FadeScroll hover className="automations-list" padding={12} top={4}>
        {content()}
      </FadeScroll>
    </>
  );
}
