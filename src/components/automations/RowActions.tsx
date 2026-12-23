// The quick buttons of an automation's row in the panel.
import type { MouseEvent } from "react";
import { Play, Square } from "lucide-react";
import type { Automation } from "../../lib/types";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";
import { useAutomationActions } from "./useAutomationActions";

/**
 * Leaves out the second click of a double click: it would undo the first, or land on the row that
 * took the place of one that left the list.
 */
const once = (action: () => void) => (e: MouseEvent) => {
  if (e.detail <= 1) action();
};

/** Opens a run's thread, with the chat in sight. */
export function useOpenThread() {
  const shrinkPanel = useUi((s) => s.shrinkPanel);
  const selectThread = useWorkspace((s) => s.selectThread);
  return (threadId: string) => {
    shrinkPanel();
    void selectThread(threadId);
  };
}

export function StopButton({ automation }: { automation: Automation }) {
  const { canStop, stopping, stop } = useAutomationActions(automation);
  return (
    <IconButton label="Stop" size="sm" aria-busy={stopping} aria-disabled={!canStop} onClick={once(stop)}>
      {stopping ? <Spinner size={12} /> : <Square size={12} fill="currentColor" strokeWidth={0} />}
    </IconButton>
  );
}

export function RunButton({ automation }: { automation: Automation }) {
  const { busy, canRun, runNow } = useAutomationActions(automation);
  const starting = busy === "run";
  const off = !canRun || busy !== undefined;
  return (
    <IconButton
      label="Run now"
      size="sm"
      aria-busy={starting}
      aria-disabled={off}
      onClick={once(() => {
        if (!off) runNow();
      })}
    >
      {starting ? <Spinner size={12} /> : <Play size={13} />}
    </IconButton>
  );
}
