// What the list and the detail of an automation share.
import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Clock, Pause, X } from "lucide-react";
import type { AutomationState } from "../../lib/automations";
import type { Automation, AutomationNotify } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { StatusMark, type Status } from "../ui/StatusMark";

const STATES: Record<AutomationState, Status> = {
  running: { tone: "none", label: "Running", running: true },
  paused: { tone: "none", label: "Paused", icon: Pause },
  failed: { tone: "bad", label: "Last run failed" },
  scheduled: { tone: "none", label: "Scheduled", icon: Clock },
};

export const NOTIFY: { id: AutomationNotify; label: string }[] = [
  { id: "all", label: "Every run" },
  { id: "failures", label: "Failures" },
  { id: "none", label: "Never" },
];

export function StateMark({ state }: { state: AutomationState }) {
  return <StatusMark {...STATES[state]} />;
}

/** The pane's title and its way out: a cross, or an arrow back once the pane covers the list. */
export function PaneHead({ title }: { title: string }) {
  const close = useAutomations((s) => s.close);
  return (
    <header className="pane-head">
      <IconButton label="Back" className="pane-back" onClick={close}>
        <ArrowLeft size={16} />
      </IconButton>
      <h2 className="truncate">{title}</h2>
      <IconButton label="Close" className="pane-close" onClick={close}>
        <X size={16} />
      </IconButton>
    </header>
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
