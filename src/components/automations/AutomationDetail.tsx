import { useCallback, useState } from "react";
import { CalendarClock, Ellipsis, Pause, Pencil, Play, Square, Trash2 } from "lucide-react";
import { lastFinished, runningRun } from "../../lib/automations";
import { effortName } from "../../lib/effort";
import { permissionName } from "../../lib/permission";
import { providerOf } from "../../lib/providers";
import { describeSchedule, formatWhen, timeUntil } from "../../lib/schedule";
import { buildWork, formatDuration, workStatus } from "../../lib/turns";
import type { Automation, AutomationRun, RunStatus } from "../../lib/types";
import { useAi } from "../../store/ai";
import { useAutomations } from "../../store/automations";
import { useLive } from "../../store/live";
import { useWorkspace } from "../../store/workspace";
import { Elapsed } from "../chat/Elapsed";
import { ExpandableText } from "../chat/ExpandableText";
import { Button } from "../ui/Button";
import { FadeScroll } from "../ui/FadeScroll";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, useMenuAnchor } from "../ui/Menu";
import { ProviderIcon } from "../ui/ProviderIcon";
import { StatusMark, type Status } from "../ui/StatusMark";
import { NOTIFY, PaneHead, StateMark, usePlace } from "./parts";
import { useAutomationActions } from "./useAutomationActions";

const RUNS: Record<RunStatus, Status> = {
  running: { tone: "none", label: "Running", running: true },
  completed: { tone: "good", label: "Completed" },
  failed: { tone: "bad", label: "Failed" },
  stopped: { tone: "none", label: "Stopped", icon: Square },
  missed: { tone: "none", label: "Missed" },
  skipped: { tone: "none", label: "Skipped" },
};

export function AutomationDetail({ id, now }: { id: string; now: number }) {
  const found = useAutomations((s) => s.list?.find((a) => a.id === id));
  // A deleted one stays as it was while the pane slides shut.
  const [kept, setKept] = useState(found);
  if (found && found !== kept) setKept(found);
  const automation = found ?? kept;
  return automation ? <Detail automation={automation} now={now} /> : null;
}

function Detail({ automation, now }: { automation: Automation; now: number }) {
  const actions = useAutomationActions(automation);
  const menu = useMenuAnchor();
  const { name, prompt, runs, timezone } = automation;

  return (
    <>
      <PaneHead title={name} />
      <div className="pane-actions">
        {actions.running ? (
          <Button className="btn btn-sm" icon={<Square size={13} />} disabled={!actions.canStop} onClick={actions.stop}>
            Stop
          </Button>
        ) : (
          <Button className="btn btn-sm" icon={<Play size={13} />} busy={actions.busy === "run"} onClick={actions.runNow}>
            Run now
          </Button>
        )}
        <Button
          className="btn btn-sm"
          icon={actions.paused ? <CalendarClock size={13} /> : <Pause size={13} />}
          busy={actions.busy === "pause"}
          onClick={actions.togglePaused}
        >
          {actions.paused ? "Resume" : "Pause"}
        </Button>
        <Button className="btn btn-sm" icon={<Pencil size={13} />} onClick={actions.edit}>
          Edit
        </Button>
        <IconButton label="More" size="sm" onClick={(e) => menu.openAt(e)}>
          <Ellipsis size={14} />
        </IconButton>
        {menu.anchor && (
          <Menu anchor={menu.anchor} width={160} onClose={menu.close}>
            <MenuItem
              icon={<Trash2 size={14} />}
              label="Delete"
              danger
              onSelect={() => {
                menu.close();
                actions.askDelete();
              }}
            />
          </Menu>
        )}
        {actions.dialog}
      </div>

      <FadeScroll className="pane-scroll" padding={16}>
        <StateNow automation={automation} now={now} />

        <section className="pane-section">
          <h3>Runs</h3>
          {runs.length === 0 ? (
            <p className="text-3">No runs yet</p>
          ) : (
            <HoverList className="run-list list-section">
              {runs.map((run) => (
                <Run key={run.id} run={run} timezone={timezone} />
              ))}
            </HoverList>
          )}
        </section>

        <section className="pane-section">
          <h3>Prompt</h3>
          <div className="automation-prompt">
            <ExpandableText key={prompt} text={prompt} />
          </div>
        </section>

        <Configuration automation={automation} />
      </FadeScroll>
    </>
  );
}

/** What the automation is doing, or when it will next. */
function StateNow({ automation, now }: { automation: Automation; now: number }) {
  const { worktreeId, paused, nextRunAt, timezone } = automation;
  const missing = useWorkspace((s) => s.loaded && worktreeId !== null && !s.worktrees.some((w) => w.id === worktreeId));
  const openForm = useAutomations((s) => s.openForm);
  const run = runningRun(automation);

  if (run) return <RunningNow run={run} />;
  if (missing) {
    return (
      <div className="pane-state">
        <StateMark state="paused" />
        <p>Its worktree was removed. Pick another folder.</p>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => openForm(automation.id)}>
          Edit
        </button>
      </div>
    );
  }
  if (paused) {
    return (
      <div className="pane-state">
        <StateMark state="paused" />
        <p>Paused. It won't run until resumed.</p>
      </div>
    );
  }
  const last = lastFinished(automation);
  return (
    <div className="pane-state">
      <StateMark state={last?.status === "failed" ? "failed" : "scheduled"} />
      <p>
        {nextRunAt === null ? (
          "No next run"
        ) : (
          <>
            Next run {formatWhen(nextRunAt, timezone)} <span className="text-2">{timeUntil(nextRunAt, now)}</span>
          </>
        )}
      </p>
    </div>
  );
}

function RunningNow({ run }: { run: AutomationRun }) {
  const { threadId, startedAt } = run;
  const turn = useLive((s) => (threadId ? s.turns[threadId] : undefined));
  const exists = useWorkspace((s) => s.threads.some((t) => t.id === threadId));
  const selectThread = useWorkspace((s) => s.selectThread);

  return (
    <div className="pane-state">
      <StateMark state="running" />
      <p>
        <span className="pane-status truncate">{turn ? (turn.notice ?? workStatus(buildWork(turn.messages))) : "Starting"}</span>{" "}
        <Elapsed since={startedAt} />
      </p>
      {threadId && exists && (
        <button type="button" className="btn btn-sm" onClick={() => void selectThread(threadId)}>
          Open thread
        </button>
      )}
    </div>
  );
}

/** One run. It opens its thread while that exists. */
function Run({ run, timezone }: { run: AutomationRun; timezone: string }) {
  const { status, trigger, startedAt, endedAt, threadId, detail } = run;
  const exists = useWorkspace((s) => s.threads.some((t) => t.id === threadId));
  const selectThread = useWorkspace((s) => s.selectThread);
  const took = endedAt !== null && (status === "completed" || status === "failed" || status === "stopped");

  const head = (
    <>
      <StatusMark {...RUNS[status]} label={undefined} />
      <span className="run-status">{RUNS[status].label}</span>
      <span className="run-when truncate">{formatWhen(startedAt, timezone)}</span>
      <span className="run-meta">
        {trigger === "manual" && <span>Manual</span>}
        {took && <span>{formatDuration(endedAt - startedAt)}</span>}
      </span>
    </>
  );

  return (
    <div className="run">
      {threadId && exists ? (
        <button type="button" className="run-head hover-item" onClick={() => void selectThread(threadId)}>
          {head}
        </button>
      ) : (
        <div className="run-head">{head}</div>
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
    <div className="run-detail">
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

function Configuration({ automation }: { automation: Automation }) {
  const { cron, timezone, reuseThread, threadId, model, effort, permission, notify } = automation;
  const place = usePlace();
  const thread = useWorkspace((s) => s.threads.find((t) => t.id === threadId)?.title);
  const info = useAi((s) => s.models.find((m) => m.id === model));
  const takesEffort = info?.efforts?.length !== 0;

  return (
    <section className="pane-section">
      <h3>Settings</h3>
      <dl className="pane-facts">
        <dt>Schedule</dt>
        <dd>{describeSchedule(cron)}</dd>
        <dt>Time zone</dt>
        <dd>{timezone}</dd>
        <dt>Folder</dt>
        <dd>{place(automation)}</dd>
        <dt>Thread</dt>
        <dd>{reuseThread ? (thread ?? "One for all runs") : "New each run"}</dd>
        <dt>Model</dt>
        <dd className="pane-model">
          <ProviderIcon provider={providerOf(model)} size={13} />
          {info?.name ?? model}
        </dd>
        {takesEffort && (
          <>
            <dt>Effort</dt>
            <dd>{effortName(effort)}</dd>
          </>
        )}
        <dt>Permission</dt>
        <dd>{permissionName(permission)}</dd>
        <dt>Notify</dt>
        <dd>{NOTIFY.find((n) => n.id === notify)?.label}</dd>
      </dl>
    </section>
  );
}
