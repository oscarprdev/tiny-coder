import { useCallback, useState } from "react";
import { Square } from "lucide-react";
import { lastOutcome, runFolder, runningRuns, tellsFolders, type Folder } from "../../lib/automations";
import { formatWhen, timeUntil } from "../../lib/schedule";
import { buildWork, formatDuration, workStatus } from "../../lib/turns";
import type { Automation, AutomationRun, RunStatus } from "../../lib/types";
import { useLive } from "../../store/live";
import { useWorkspace } from "../../store/workspace";
import { Elapsed } from "../chat/Elapsed";
import { HoverList } from "../ui/HoverList";
import { StatusMark, type Status } from "../ui/StatusMark";
import { ProjectChip } from "./ProjectChip";

export const RUNS: Record<RunStatus, Status & { label: string }> = {
  running: { tone: "none", label: "Running", running: true },
  completed: { tone: "good", label: "Completed" },
  failed: { tone: "bad", label: "Failed" },
  stopped: { tone: "none", label: "Stopped", icon: Square },
  missed: { tone: "none", label: "Missed" },
  skipped: { tone: "none", label: "Skipped" },
};

/** What an automation is doing, or when it will next, in a line. */
export function StateNow({ automation, now }: { automation: Automation; now: number }) {
  const { paused, nextRunAt, timezone } = automation;
  const running = runningRuns(automation);
  if (running.length > 1) return <p className="automation-state">{running.length} running</p>;
  const [run] = running;
  if (run) return <RunningNow run={run} />;
  if (paused) return <p className="automation-state">Draft. It isn't scheduled.</p>;
  return (
    <p className="automation-state">
      {nextRunAt === null ? "No next run" : `Next run ${formatWhen(nextRunAt, timezone)}, ${timeUntil(nextRunAt, now)}`}
      {lastOutcome(automation) === "failed" && (automation.moreTargets?.length ? ". A project's last run failed." : ". The last one failed.")}
    </p>
  );
}

function RunningNow({ run }: { run: AutomationRun }) {
  return (
    <p className="automation-state">
      <RunProgress run={run} />
    </p>
  );
}

/** What a run is on, and for how long. It renders at each step of the agent. */
export function RunProgress({ run }: { run: AutomationRun }) {
  const turn = useLive((s) => (run.threadId ? s.turns[run.threadId] : undefined));
  return (
    <>
      <span className="truncate">{turn ? (turn.notice ?? workStatus(buildWork(turn.messages))) : "Running"}</span>
      <Elapsed since={run.startedAt} />
    </>
  );
}

interface Opens {
  onOpenThread: (threadId: string) => void;
  onOpenReport: (run: AutomationRun) => void;
}

/** Its runs, newest first. A finished one opens its report, any other its thread while that exists. */
export function RunHistory({ automation, onOpenThread, onOpenReport }: Opens & { automation: Automation }) {
  const { runs, timezone } = automation;
  const several = tellsFolders(automation);
  return (
    <section className="run-history">
      <h3>Runs</h3>
      {runs.length === 0 ? (
        <p className="text-3">No runs yet</p>
      ) : (
        <HoverList className="history-list list-section">
          {runs.map((run) => (
            <Run
              key={run.id}
              run={run}
              folder={several ? runFolder(automation, run) : null}
              timezone={timezone}
              onOpenThread={onOpenThread}
              onOpenReport={onOpenReport}
            />
          ))}
        </HoverList>
      )}
    </section>
  );
}

interface RunProps extends Opens {
  run: AutomationRun;
  /** Where it was, told when the automation runs in several places. */
  folder: Folder | null;
  timezone: string;
}

/** How long a run that went to an end took; null for one going, or that never ran. */
export function runTook({ status, startedAt, endedAt }: AutomationRun): string | null {
  const ran = status === "completed" || status === "failed" || status === "stopped";
  return ran && endedAt !== null ? formatDuration(endedAt - startedAt) : null;
}

function Run({ run, folder, timezone, onOpenThread, onOpenReport }: RunProps) {
  const { status, trigger, startedAt, threadId, detail } = run;
  const exists = useWorkspace((s) => s.threads.some((t) => t.id === threadId));
  const took = runTook(run);
  const finished = status === "completed" || status === "failed" || status === "stopped";
  const open = finished ? () => onOpenReport(run) : threadId && exists ? () => onOpenThread(threadId) : null;

  const head = (
    <>
      <StatusMark {...RUNS[status]} label={undefined} />
      <span className="history-status">{RUNS[status].label}</span>
      {folder && <ProjectChip folders={[folder]} />}
      <span className="history-when truncate">{formatWhen(startedAt, timezone)}</span>
      <span className="history-meta">
        {trigger === "manual" && <span>Manual</span>}
        {took && <span>{took}</span>}
      </span>
    </>
  );

  return (
    <div>
      {open ? (
        <button type="button" className="history-head hover-item" onClick={open}>
          {head}
        </button>
      ) : (
        <div className="history-head">{head}</div>
      )}
      {detail && <RunDetail text={detail} />}
    </div>
  );
}

/** One line of what a run answered, or why it failed, which opens when there is more. */
function RunDetail({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const measure = useCallback(
    (node: HTMLParagraphElement) => {
      // Open, it is all there: what was told of the folded line stands.
      if (open) return;
      const read = () => setCut(node.scrollWidth > node.clientWidth || text.includes("\n"));
      read();
      const observer = new ResizeObserver(read);
      observer.observe(node);
      return () => observer.disconnect();
    },
    [open, text],
  );

  return (
    <div className="history-detail">
      <p ref={measure} className={open ? "is-open" : "truncate"}>
        {text}
      </p>
      {cut && (
        <button type="button" className="expandable-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}
