import { useState } from "react";
import { runningRun } from "../../lib/automations";
import type { Automation } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { useWorkspace } from "../../store/workspace";
import { ConfirmDialog } from "../ui/ConfirmDialog";

/** What can be done with an automation, for its row and its detail. `dialog` is what deleting asks. */
export function useAutomationActions(automation: Automation) {
  const { id, name, paused } = automation;
  const run = runningRun(automation);
  const busy = useAutomations((s) => s.busy[id]);
  const runNow = useAutomations((s) => s.runNow);
  const setPaused = useAutomations((s) => s.setPaused);
  const remove = useAutomations((s) => s.remove);
  const openForm = useAutomations((s) => s.openForm);
  const stopTurn = useWorkspace((s) => s.stopTurn);
  const [confirming, setConfirming] = useState(false);

  return {
    busy,
    running: run !== null,
    paused,
    /** A run has no turn to stop until its thread is there. */
    canStop: run?.threadId != null,
    runNow: () => void runNow(id),
    stop: () => {
      if (run?.threadId) void stopTurn(run.threadId);
    },
    togglePaused: () => void setPaused(id, !paused),
    edit: () => openForm(id),
    askDelete: () => setConfirming(true),
    dialog: confirming && (
      <ConfirmDialog
        title={`Delete “${name}”?`}
        body={run ? "Its running turn stops. Its threads stay." : "It won't run again. Its threads stay."}
        confirmLabel="Delete"
        danger
        busy={busy === "delete"}
        onConfirm={() => void remove(id).then(() => setConfirming(false))}
        onClose={() => setConfirming(false)}
      />
    ),
  };
}
