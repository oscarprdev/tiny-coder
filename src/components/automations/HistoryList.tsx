import { History } from "lucide-react";
import { pastRuns, runFolder, type PastRun } from "../../lib/automations";
import { formatWhen } from "../../lib/schedule";
import { useAutomations } from "../../store/automations";
import { FadeScroll } from "../ui/FadeScroll";
import { StatusMark } from "../ui/StatusMark";
import { usePendingList } from "./AutomationList";
import { ProjectChip } from "./ProjectChip";
import { RUNS, runTook } from "./RunHistory";

/** Every finished run, newest first. One opens its report. */
export function HistoryList() {
  const list = useAutomations((s) => s.list);
  const pending = usePendingList();
  const past = pastRuns(list ?? []);

  const content = () => {
    if (pending) return pending;
    if (past.length === 0) {
      return (
        <div className="panel-empty">
          <History size={22} className="text-3" />
          <p>No runs yet</p>
        </div>
      );
    }
    return (
      <ul className="automation-rows list-section">
        {past.map(({ automation, run }) => (
          <HistoryRow key={run.id} automation={automation} run={run} />
        ))}
      </ul>
    );
  };

  return (
    <FadeScroll hover className="automations-list" padding={12} top={4}>
      {content()}
    </FadeScroll>
  );
}

function HistoryRow({ automation, run }: PastRun) {
  const selected = useAutomations((s) => s.report?.run.id === run.id);
  const openReport = useAutomations((s) => s.openReport);
  const when = [formatWhen(run.startedAt, automation.timezone), runTook(run)].filter(Boolean).join(" · ");

  return (
    <li className={`automation-row hover-item${selected ? " is-selected" : ""}`}>
      <button type="button" className="automation-open" aria-haspopup="dialog" onClick={() => openReport(automation.id, run)}>
        <span className="automation-mark">
          <StatusMark {...RUNS[run.status]} />
        </span>
        <span className="automation-text">
          <span className="automation-title">
            <span className="automation-name truncate">{automation.name}</span>
            <ProjectChip folders={[runFolder(automation, run)]} />
          </span>
          <span className="automation-details">
            <span className="automation-meta truncate">{when}</span>
          </span>
        </span>
      </button>
    </li>
  );
}
