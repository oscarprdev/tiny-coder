import { useCallback, useState } from "react";
import { Square } from "lucide-react";
import { lastFinished, runningRun } from "../../lib/automations";
import { formatWhen, timeUntil } from "../../lib/schedule";
import { buildWork, formatDuration, workStatus } from "../../lib/turns";
import type { Automation, AutomationRun, RunStatus } from "../../lib/types";
import { useLive } from "../../store/live";
import { useWorkspace } from "../../store/workspace";
import { Elapsed } from "../chat/Elapsed";
import { HoverList } from "../ui/HoverList";
import { StatusMark, type Status } from "../ui/StatusMark";

const RUNS: Record<RunStatus, Status & { label: string }> = {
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
  const run = runningRun(automation);
  if (run) return <RunningNow run={run} />;
  if (paused) return <p className="automation-state">Paused. It won't run until resumed.</p>;
  return (
    <p className="automation-state">
      {nextRunAt === null ? "No next run" : `Next run ${formatWhen(nextRunAt, timezone)}, ${timeUntil(nextRunAt, now)}`}
      {lastFinished(automation)?.status === "failed" && ". The last one failed."}
    </p>
  );
}

function RunningNow({ run }: { run: AutomationRun }) {
  const turn = useLive((s) => (run.threadId ? s.turns[run.threadId] : undefined));
  return (
    <p className="automation-state">
      <span className="truncate">{turn ? (turn.notice ?? workStatus(buildWork(turn.messages))) : "Running"}</span>
      <Elapsed since={run.startedAt} />
    </p>
  );
}

/** Its runs, newest first. One opens its thread while that exists. */
export function RunHistory({ automation, onOpenThread }: { automation: Automation; onOpenThread: (threadId: string) => void }) {
  const { runs, timezone } = automation;
  return (
    <section className="run-history">
      <h3>Runs</h3>
      {runs.length === 0 ? (
        <p className="text-3">No runs yet</p>
      ) : (
        <HoverList className="history-list list-section">
          {runs.map((run) => (
            <Run key={run.id} run={run} timezone={timezone} onOpenThread={onOpenThread} />
          ))}
        </HoverList>
      )}
    </section>
  );
}

function Run({ run, timezone, onOpenThread }: { run: AutomationRun; timezone: string; onOpenThread: (threadId: string) => void }) {
  const { status, trigger, startedAt, endedAt, threadId, detail } = run;
  const exists = useWorkspace((s) => s.threads.some((t) => t.id === threadId));
  const took = endedAt !== null && (status === "completed" || status === "failed" || status === "stopped");

  const head = (
    <>
      <StatusMark {...RUNS[status]} label={undefined} />
      <span className="history-status">{RUNS[status].label}</span>
      <span className="history-when truncate">{formatWhen(startedAt, timezone)}</span>
      <span className="history-meta">
        {trigger === "manual" && <span>Manual</span>}
        {took && <span>{formatDuration(endedAt - startedAt)}</span>}
      </span>
    </>
  );

  return (
    <div>
      {threadId && exists ? (
        <button type="button" className="history-head hover-item" onClick={() => onOpenThread(threadId)}>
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
