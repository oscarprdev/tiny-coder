import { useState } from "react";
import { deleteNotice, goingRuns, hasIdleTarget } from "../../lib/automations";
import type { Automation } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { useWorkspace } from "../../store/workspace";
import { useFullAccessGate } from "../chat/PermissionPicker";
import { ConfirmDialog } from "../ui/ConfirmDialog";

/** What can be done with an automation, for its menu and its dialog. `dialog` is what some of it asks. */
export function useAutomationActions(automation: Automation) {
  const { id, name, paused, permission } = automation;
  const list = useAutomations((s) => s.list);
  // With the steps of its workflow: they keep it running, and Stop is for them too.
  const running = goingRuns(automation, list ?? []);
  const busy = useAutomations((s) => s.busy[id]);
  const runNow = useAutomations((s) => s.runNow);
  const setPaused = useAutomations((s) => s.setPaused);
  const remove = useAutomations((s) => s.remove);
  const stop = useAutomations((s) => s.stop);
  const told = useAutomations((s) => s.stopping[id]);
  const stopping = running.some((run) => told?.includes(run.id));
  /** What deleting will take, as it was when asked: it changes while it happens. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const gate = useFullAccessGate();
  /** A run has no turn to stop until its thread is there, and Stop is for all of them. */
  const canStop = running.length > 0 && running.every((run) => run.threadId !== null) && !stopping;

  return {
    busy,
    running: running.length > 0,
    /** Some folder of it is free, though others may be at work. */
    canRun: hasIdleTarget(automation, running),
    paused,
    canStop,
    stopping,
    runNow: () => void runNow(id),
    stop: () => {
      if (canStop) stop(id);
    },
    /** Draft to Ready and back. */
    toggleStatus: () => {
      if (paused) gate.ask(permission, () => void setPaused(id, false));
      else void setPaused(id, true);
    },
    askDelete: () => {
      const threads = useWorkspace.getState().threads.filter((t) => t.automationId === id).length;
      setConfirming(deleteNotice(running.length > 0, threads));
    },
    dialog: (
      <>
        {gate.dialog}
        {confirming !== null && (
          <ConfirmDialog
            title={`Delete “${name}”?`}
            body={confirming}
            confirmLabel="Delete"
            danger
            busy={busy === "delete"}
            onConfirm={() => void remove(id).then(() => setConfirming(null))}
            onClose={() => setConfirming(null)}
          />
        )}
      </>
    ),
  };
}
