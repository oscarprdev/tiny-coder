import { Link2, MessageSquare, Play, Square, SquarePen, Trash2 } from "lucide-react";
import { runToOpen } from "../../lib/runThread";
import type { Automation, AutomationRun } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { useWorkspace } from "../../store/workspace";
import { MenuItem, MenuSeparator } from "../ui/Menu";
import { useMoreMenu, type PickItem } from "../ui/MoreMenu";
import { useOpenThread } from "./RowActions";
import { DRAFT, READY } from "./StatusBadge";
import { useAutomationActions } from "./useAutomationActions";

/** The menu of an automation, the same on its row and on its card. `dialog` is what some of it asks. */
export function useAutomationMenu(automation: Automation) {
  const actions = useAutomationActions(automation);
  const openDialog = useAutomations((s) => s.openDialog);
  // The status the menu would give it.
  const OtherStatus = (actions.paused ? READY : DRAFT).icon;
  const { onContextMenu, more } = useMoreMenu((pick) => (
    <>
      <MenuItem icon={<SquarePen size={14} />} label="Edit" onSelect={pick(() => openDialog(automation.id))} />
      <OpenRun runs={automation.runs} pick={pick} />
      {actions.running && (
        <MenuItem icon={<Square size={14} />} label="Stop" disabled={!actions.canStop} onSelect={pick(actions.stop)} />
      )}
      {actions.canRun && (
        <MenuItem icon={<Play size={14} />} label="Run now" disabled={!!actions.busy} onSelect={pick(actions.runNow)} />
      )}
      <MenuItem
        icon={<OtherStatus size={14} />}
        label={actions.paused ? "Mark as ready" : "Convert to draft"}
        disabled={!!actions.busy}
        onSelect={pick(actions.toggleStatus)}
      />
      <MenuSeparator />
      <MenuItem icon={<Trash2 size={14} />} label="Delete" danger onSelect={pick(actions.askDelete)} />
      <LinkItem id={automation.id} pick={pick} />
    </>
  ));
  return { onContextMenu, more, dialog: actions.dialog };
}

/** Its own component, so that only an open menu looks for the thread, not each row. */
function OpenRun({ runs, pick }: { runs: AutomationRun[]; pick: PickItem }) {
  const openThread = useOpenThread();
  const run = useWorkspace((s) => runToOpen(runs, (id) => s.threads.some((t) => t.id === id)));
  const threadId = run?.threadId;
  if (!threadId) return null;
  return (
    <MenuItem
      icon={<MessageSquare size={14} />}
      label={run.status === "running" ? "Open thread" : "Open last run"}
      onSelect={pick(() => openThread(threadId))}
    />
  );
}

/** The last of an automation's menus. Off while there is no other automation to link. */
export function LinkItem({ id, pick }: { id: string; pick: PickItem }) {
  const openWorkflow = useAutomations((s) => s.openWorkflow);
  const alone = useAutomations((s) => (s.list?.length ?? 0) < 2);
  return (
    <>
      <MenuSeparator />
      <MenuItem icon={<Link2 size={14} />} label="Link automations" disabled={alone} onSelect={pick(() => openWorkflow(id))} />
    </>
  );
}
