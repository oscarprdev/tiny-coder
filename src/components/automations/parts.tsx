// What the views of an automation share.
import { useCallback, useEffect, useState } from "react";
import { Pause, Square } from "lucide-react";
import type { AutomationState } from "../../lib/automations";
import { effortName } from "../../lib/effort";
import { effortFor } from "../../lib/models";
import { permissionName } from "../../lib/permission";
import { markOf, providerOf } from "../../lib/providers";
import type { Automation } from "../../lib/types";
import { useAi } from "../../store/ai";
import { useWorkspace } from "../../store/workspace";
import { effortLevels } from "../chat/EffortPicker";
import { permissionFor } from "../chat/PermissionPicker";
import { ProviderIcon } from "../ui/ProviderIcon";
import { StatusMark, type Status } from "../ui/StatusMark";

const STATES: Record<Exclude<AutomationState, "scheduled">, Status> = {
  running: { tone: "none", label: "Running", running: true },
  paused: { tone: "none", label: "Paused", icon: Pause },
  failed: { tone: "bad", label: "Last run failed" },
  stopped: { tone: "none", label: "Last run stopped", icon: Square },
};

/** What is out of the ordinary. One that only waits for its time has no mark. */
export function StateMark({ state }: { state: AutomationState }) {
  if (state === "scheduled") return null;
  return <StatusMark {...STATES[state]} />;
}

/** What an automation runs with: its model, effort and permission. */
export function AutomationSetup({ automation }: { automation: Automation }) {
  const model = useAi((s) => s.models.find((m) => m.id === automation.model));
  const mark = markOf(automation.model);
  const text = [
    // A model that is no longer listed goes by its id.
    model?.name ?? automation.model.replace(/^[a-z]*:/, ""),
    effortLevels(model).length > 0 && effortName(effortFor(automation.effort, model)),
    permissionName(permissionFor(automation.permission, providerOf(automation.model))),
  ];
  return (
    <span className="automation-setup">
      {mark && <ProviderIcon provider={mark} size={12} />}
      <span className="truncate">{text.filter(Boolean).join(" · ")}</span>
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
