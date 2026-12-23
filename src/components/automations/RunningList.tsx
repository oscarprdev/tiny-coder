import { CirclePlay, Square } from "lucide-react";
import { runningRun } from "../../lib/automations";
import { buildWork, workStatus } from "../../lib/turns";
import type { Automation, AutomationRun } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { useLive } from "../../store/live";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { Elapsed } from "../chat/Elapsed";
import { FadeScroll } from "../ui/FadeScroll";
import { IconButton } from "../ui/IconButton";
import { ReadError } from "../ui/ReadError";
import { ListSkeleton } from "./AutomationList";
import { StateMark, usePlace } from "./parts";

/** The automations at work now. A click opens the thread each runs in. */
export function RunningList() {
  const list = useAutomations((s) => s.list);
  const error = useAutomations((s) => s.error);
  const load = useAutomations((s) => s.load);
  const running = (list ?? []).flatMap((automation) => {
    const run = runningRun(automation);
    return run ? [{ automation, run }] : [];
  });

  if (list !== null && running.length === 0) {
    return (
      <div className="panel-empty">
        <CirclePlay size={22} className="text-3" />
        <p>Nothing is running</p>
      </div>
    );
  }
  return (
    <FadeScroll hover className="automations-list" padding={12} top={4}>
      {list === null ? (
        error ? (
          <ReadError message={error} onRetry={() => void load()} />
        ) : (
          <ListSkeleton />
        )
      ) : (
        <ul className="automation-rows list-section">
          {running.map(({ automation, run }) => (
            <RunningRow key={run.id} automation={automation} run={run} />
          ))}
        </ul>
      )}
    </FadeScroll>
  );
}

function RunningRow({ automation, run }: { automation: Automation; run: AutomationRun }) {
  const { threadId, startedAt } = run;
  const place = usePlace();
  const turn = useLive((s) => (threadId ? s.turns[threadId] : undefined));
  const exists = useWorkspace((s) => s.threads.some((t) => t.id === threadId));
  const selectThread = useWorkspace((s) => s.selectThread);
  const stopTurn = useWorkspace((s) => s.stopTurn);
  const shrinkPanel = useUi((s) => s.shrinkPanel);

  const text = (
    <>
      <span className="automation-mark">
        <StateMark state="running" />
      </span>
      <span className="automation-text">
        <span className="automation-title">
          <span className="automation-name truncate">{automation.name}</span>
          <span className="automation-place truncate">{place(automation)}</span>
        </span>
        <span className="automation-meta truncate">
          {turn ? (turn.notice ?? workStatus(buildWork(turn.messages))) : threadId && exists ? "Working" : "Starting"}
        </span>
      </span>
      <span className="automation-next">
        <Elapsed since={startedAt} />
      </span>
    </>
  );

  return (
    <li className="automation-row hover-item">
      {/* A run has no thread to open, nor a turn to stop, until its thread is there. */}
      {threadId && exists ? (
        <button
          type="button"
          className="automation-open"
          onClick={() => {
            shrinkPanel();
            void selectThread(threadId);
          }}
        >
          {text}
        </button>
      ) : (
        <div className="automation-open">{text}</div>
      )}
      <span className="automation-slot">
        {threadId && (
          <IconButton label="Stop" size="sm" onClick={() => void stopTurn(threadId)}>
            <Square size={12} fill="currentColor" strokeWidth={0} />
          </IconButton>
        )}
      </span>
    </li>
  );
}
