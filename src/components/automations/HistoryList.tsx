import { History } from "lucide-react";
import { pastRuns, runFolder } from "../../lib/automations";
import { timeAgo } from "../../lib/links";
import { formatWhen } from "../../lib/schedule";
import { useAutomations } from "../../store/automations";
import { AutomationRow } from "./AutomationRow";
import { AutomationRows } from "./AutomationRows";
import { RUNS, runTook, useMinute } from "./parts";

/** Every finished run, newest first. One opens its report. */
export function HistoryList() {
  const list = useAutomations((s) => s.list);
  const report = useAutomations((s) => s.report?.run.id);
  const openReport = useAutomations((s) => s.openReport);
  const now = useMinute();

  return (
    <AutomationRows
      empty={
        <div className="panel-empty">
          <History size={22} className="text-3" />
          <p>No runs yet</p>
        </div>
      }
    >
      {pastRuns(list ?? []).map(({ automation, run }) => (
        <AutomationRow
          key={run.id}
          automation={automation}
          mark={RUNS[run.status]}
          folders={[runFolder(automation, run)]}
          note={timeAgo(run.startedAt, now)}
          detail={[formatWhen(run.startedAt, automation.timezone), runTook(run)].filter(Boolean).join(" · ")}
          selected={report === run.id}
          onOpen={() => openReport(automation.id, run)}
        />
      ))}
    </AutomationRows>
  );
}
