// The quick buttons of an automation's row in the panel.
import type { MouseEvent } from "react";
import { Play, Square } from "lucide-react";
import type { Automation } from "../../lib/types";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { Button } from "../ui/Button";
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
    void selectThread(threadId);
    // After it: the panel on screen is then that thread's own.
    shrinkPanel();
  };
}

/**
 * Run and Stop on a row, `labelled` with their names. Both are always there, off while they can't be
 * used.
 */
export function RunStop({ automation, labelled }: { automation: Automation; labelled: boolean }) {
  const { busy, canRun, runNow, canStop, stopping, stop } = useAutomationActions(automation);
  const starting = busy === "run";
  const off = !canRun || busy !== undefined;
  const run = once(() => {
    if (!off) runNow();
  });
  const play = <Play size={13} />;
  const square = <Square size={12} fill="currentColor" strokeWidth={0} />;

  if (labelled) {
    return (
      <>
        <Button className="btn btn-sm" icon={play} busy={starting} aria-disabled={off} onClick={run}>
          Run
        </Button>
        <Button className="btn btn-sm" icon={square} busy={stopping} aria-disabled={!canStop} onClick={once(stop)}>
          Stop
        </Button>
      </>
    );
  }
  return (
    <>
      <IconButton label="Run now" size="sm" aria-busy={starting} aria-disabled={off} onClick={run}>
        {starting ? <Spinner size={12} /> : play}
      </IconButton>
      <IconButton label="Stop" size="sm" aria-busy={stopping} aria-disabled={!canStop} onClick={once(stop)}>
        {stopping ? <Spinner size={12} /> : square}
      </IconButton>
    </>
  );
}
