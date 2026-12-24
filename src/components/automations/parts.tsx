// What the views of an automation share.
import { useCallback, useEffect, useState } from "react";
import { Clock, Square } from "lucide-react";
import { goingRuns, targetsOf, timeLeft, type AutomationState } from "../../lib/automations";
import { effortName } from "../../lib/effort";
import { effortFor } from "../../lib/models";
import { permissionName } from "../../lib/permission";
import { markOf, providerOf } from "../../lib/providers";
import { describeSchedule } from "../../lib/schedule";
import { buildWork, formatDuration, workStatus } from "../../lib/turns";
import type { Automation, AutomationRun, RunStatus } from "../../lib/types";
import { useAi } from "../../store/ai";
import { useAutomations } from "../../store/automations";
import { useLive } from "../../store/live";
import { useWorkspace } from "../../store/workspace";
import { effortLevels } from "../chat/EffortPicker";
import { Elapsed } from "../chat/Elapsed";
import { permissionFor } from "../chat/PermissionPicker";
import { ProviderIcon } from "../ui/ProviderIcon";
import { StatusMark, type Status } from "../ui/StatusMark";

export const STATES: Record<AutomationState, Status> = {
  running: { tone: "none", label: "Running", running: true },
  failed: { tone: "bad", label: "Last run failed" },
  stopped: { tone: "none", label: "Last run stopped", icon: Square },
  scheduled: { tone: "none", label: "Scheduled", icon: Clock },
};

export const RUNS: Record<RunStatus, Status> = {
  running: { tone: "none", label: "Running", running: true },
  completed: { tone: "good", label: "Completed" },
  failed: { tone: "bad", label: "Failed" },
  stopped: { tone: "none", label: "Stopped", icon: Square },
  missed: { tone: "none", label: "Missed" },
  skipped: { tone: "none", label: "Skipped" },
};

/** What is out of the ordinary with its runs. One that only waits has no mark. */
export function StateMark({ state }: { state: AutomationState }) {
  if (state === "scheduled") return null;
  return <StatusMark {...STATES[state]} />;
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

/** How long a run that went to an end took; null for one going, or that never ran. */
export function runTook({ status, startedAt, endedAt }: AutomationRun): string | null {
  const ran = status === "completed" || status === "failed" || status === "stopped";
  return ran && endedAt !== null ? formatDuration(endedAt - startedAt) : null;
}

/** What the panel's row of an automation says in Executions and Upcoming; it opens the dialog. */
export function useScheduledRow(now: number) {
  const open = useAutomations((s) => s.open);
  const openDialog = useAutomations((s) => s.openDialog);
  const list = useAutomations((s) => s.list);
  return (automation: Automation) => {
    const going = goingRuns(automation, list ?? []);
    const [run] = going;
    const left = timeLeft(automation, now, going);
    return {
      folders: automation.own ? null : targetsOf(automation),
      links: true,
      note: left,
      detail: run ? <RunProgress run={run} /> : `${describeSchedule(automation.cron)} · ${left}`,
      selected: open === automation.id,
      onOpen: () => openDialog(automation.id),
    };
  };
}

/** What an automation runs with, on one line: its model, effort and permission. */
export function AutomationModel({ automation }: { automation: Automation }) {
  const model = useAi((s) => s.models.find((m) => m.id === automation.model));
  const mark = markOf(automation.model);
  const words = [
    // A model that is no longer listed goes by its id.
    model?.name ?? automation.model.replace(/^[a-z]*:/, ""),
    effortLevels(model).length > 0 ? effortName(effortFor(automation.effort, model)) : null,
    permissionName(permissionFor(automation.permission, providerOf(automation.model))),
  ];
  return (
    <span className="automation-model">
      {mark && <ProviderIcon provider={mark} size={12} />}
      <span className="truncate">{words.filter(Boolean).join(" · ")}</span>
    </span>
  );
}

/** Where an automation runs: "project", or "project / worktree". */
export function usePlace() {
  const projects = useWorkspace((s) => s.projects);
  const worktrees = useWorkspace((s) => s.worktrees);
  return useCallback(
    ({ projectId, worktreeId }: Pick<Automation, "projectId" | "worktreeId">) => {
      const project = projects.find((p) => p.id === projectId)?.name ?? "Unknown project";
      if (!worktreeId) return project;
      return `${project} / ${worktrees.find((w) => w.id === worktreeId)?.name ?? "removed worktree"}`;
    },
    [projects, worktrees],
  );
}

/** The time now, moved on each minute, for what says how long ago or how soon. */
export function useMinute(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  // Never behind what just happened: a render can come well after the last tick.
  return Math.max(now, Math.floor(Date.now() / 60_000) * 60_000);
}
