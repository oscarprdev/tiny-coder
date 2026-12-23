// What the list and the detail of an automation share.
import { useCallback, useEffect, useState } from "react";
import { Clock, Pause } from "lucide-react";
import type { AutomationState } from "../../lib/automations";
import type { Automation } from "../../lib/types";
import { useWorkspace } from "../../store/workspace";
import { StatusMark, type Status } from "../ui/StatusMark";

const STATES: Record<AutomationState, Status> = {
  running: { tone: "none", label: "Running", running: true },
  paused: { tone: "none", label: "Paused", icon: Pause },
  failed: { tone: "bad", label: "Last run failed" },
  scheduled: { tone: "none", label: "Scheduled", icon: Clock },
};

export function StateMark({ state }: { state: AutomationState }) {
  return <StatusMark {...STATES[state]} />;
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
