// What the views of an automation share.
import { useCallback, useEffect, useState } from "react";
import { Square } from "lucide-react";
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
  failed: { tone: "bad", label: "Last run failed" },
  stopped: { tone: "none", label: "Last run stopped", icon: Square },
};

/** What is out of the ordinary with its runs. One that only waits has no mark. */
export function StateMark({ state }: { state: AutomationState }) {
  if (state === "scheduled") return null;
  return <StatusMark {...STATES[state]} />;
}

/** What an automation runs with, a line each: its model, effort and permission. */
export function AutomationModel({ automation }: { automation: Automation }) {
  const model = useAi((s) => s.models.find((m) => m.id === automation.model));
  const mark = markOf(automation.model);
  return (
    <>
      <span className="automation-model">
        {mark && <ProviderIcon provider={mark} size={12} />}
        {/* A model that is no longer listed goes by its id. */}
        <span className="truncate">{model?.name ?? automation.model.replace(/^[a-z]*:/, "")}</span>
      </span>
      {effortLevels(model).length > 0 && <span className="truncate">{effortName(effortFor(automation.effort, model))}</span>}
      <span className="truncate">{permissionName(permissionFor(automation.permission, providerOf(automation.model)))}</span>
    </>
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
