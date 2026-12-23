import { MessageSquare, Play, Square, SquarePen, Trash2 } from "lucide-react";
import { runToOpen } from "../../lib/runThread";
import type { Automation } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { useWorkspace } from "../../store/workspace";
import { MenuItem, MenuSeparator } from "../ui/Menu";
import { BookmarkItem, useMoreMenu } from "../ui/MoreMenu";
import { useOpenThread } from "./RowActions";
import { DRAFT, READY } from "./StatusBadge";
import { useAutomationActions } from "./useAutomationActions";

/** The menu of an automation, the same on its row and on its card. `dialog` is what some of it asks. */
export function useAutomationMenu(automation: Automation) {
  const actions = useAutomationActions(automation);
  const openDialog = useAutomations((s) => s.openDialog);
  const openThread = useOpenThread();
  const run = useWorkspace((s) => runToOpen(automation.runs, (id) => s.threads.some((t) => t.id === id)));
  const threadId = run?.threadId;
  // The status the menu would give it.
  const OtherStatus = (actions.paused ? READY : DRAFT).icon;
  const { onContextMenu, more } = useMoreMenu((pick) => (
    <>
      <MenuItem icon={<SquarePen size={14} />} label="Edit" onSelect={pick(() => openDialog(automation.id))} />
      {threadId && (
        <MenuItem
          icon={<MessageSquare size={14} />}
          label={run.status === "running" ? "Open thread" : "Open last run"}
          onSelect={pick(() => openThread(threadId))}
        />
      )}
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
      <BookmarkItem on={actions.bookmarked} onSelect={pick(actions.toggleBookmark)} />
      <MenuSeparator />
      <MenuItem icon={<Trash2 size={14} />} label="Delete" danger onSelect={pick(actions.askDelete)} />
    </>
  ));
  return { bookmarked: actions.bookmarked, onContextMenu, more, dialog: actions.dialog };
}
