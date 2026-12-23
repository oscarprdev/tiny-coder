import { useState } from "react";
import { gitRunAction } from "../../lib/commands";
import type { PipelineGroup, PipelineJob, RunAction } from "../../lib/types";
import { useForge } from "../../store/forge";
import { reportError, useToasts } from "../../store/toasts";
import { placeLabel } from "../../store/workspace";

/** The forge takes a moment to show a rerun, and a run some more to stop. */
const RELOAD_AFTER_MS = { rerun: [3000], stop: [3000, 5000] };

export interface RunActions {
  /** The group as it is after what was asked for, until the forge says so itself. */
  shown: (group: PipelineGroup) => PipelineGroup;
  /** What was asked of a group and isn't settled yet. Nothing else can be meanwhile. */
  asked: (group: PipelineGroup) => RunAction | null;
  act: (group: PipelineGroup, action: RunAction) => Promise<void>;
  /** Jobs that passed can be run again with the rest, not only one by one. */
  rerunsAll: boolean;
}

function runsAgain(job: PipelineJob, action: RunAction): boolean {
  if (action.kind === "rerunJob") return job.rerunId === action.id;
  return action.kind === "rerun" || (action.kind === "rerunFailed" && job.status === "failed");
}

/** Runs workflows and their jobs again, or stops them, then reads them with `reload`. */
export function useRunActions(rootId: string, number: number, reload: () => Promise<void>): RunActions {
  const [pending, setPending] = useState<{ group: string; action: RunAction }[]>([]);
  const forge = useForge(rootId);
  const asked = (group: PipelineGroup) => pending.find((p) => p.group === group.id)?.action ?? null;

  const shown = (group: PipelineGroup): PipelineGroup => {
    const action = asked(group);
    if (!action || action.kind === "stop") return group;
    const stages = group.stages.map((stage) =>
      stage.map((job): PipelineJob => (runsAgain(job, action) ? { ...job, status: "queued" } : job)),
    );
    return { ...group, stages };
  };

  const act = async (group: PipelineGroup, action: RunAction) => {
    const stop = action.kind === "stop";
    const where = placeLabel(rootId, forge.ref(number));
    setPending((all) => [...all, { group: group.id, action }]);
    try {
      await gitRunAction(rootId, action);
      useToasts.getState().show(stop ? "Stop requested" : "Rerun requested", where);
      for (const ms of RELOAD_AFTER_MS[stop ? "stop" : "rerun"]) {
        await new Promise((resolve) => window.setTimeout(resolve, ms));
        await reload();
      }
    } catch (e) {
      reportError(e, `${stop ? "Stop" : "Rerun"} failed · ${where}`);
      await reload();
    } finally {
      setPending((all) => all.filter((p) => p.group !== group.id));
    }
  };

  return { shown, asked, act, rerunsAll: forge.rerunsAll };
}
