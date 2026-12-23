import { CalendarClock, Pause, Pencil, Play, Square, Trash2 } from "lucide-react";
import type { Automation } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { MenuItem, MenuSeparator } from "../ui/Menu";
import { BookmarkItem, useMoreMenu } from "../ui/MoreMenu";
import { useAutomationActions } from "./useAutomationActions";

/** The menu of an automation, the same on its row and on its card. `dialog` is what deleting asks. */
export function useAutomationMenu(automation: Automation) {
  const actions = useAutomationActions(automation);
  const openDialog = useAutomations((s) => s.openDialog);
  const { onContextMenu, more } = useMoreMenu((pick) => (
    <>
      <MenuItem icon={<Pencil size={14} />} label="Edit" onSelect={pick(() => openDialog(automation.id))} />
      {actions.running ? (
        <MenuItem icon={<Square size={14} />} label="Stop" disabled={!actions.canStop} onSelect={pick(actions.stop)} />
      ) : (
        <MenuItem icon={<Play size={14} />} label="Run now" disabled={!!actions.busy} onSelect={pick(actions.runNow)} />
      )}
      <MenuItem
        icon={actions.paused ? <CalendarClock size={14} /> : <Pause size={14} />}
        label={actions.paused ? "Resume" : "Pause"}
        disabled={!!actions.busy}
        onSelect={pick(actions.togglePaused)}
      />
      <BookmarkItem on={actions.bookmarked} onSelect={pick(actions.toggleBookmark)} />
      <MenuSeparator />
      <MenuItem icon={<Trash2 size={14} />} label="Delete" danger onSelect={pick(actions.askDelete)} />
    </>
  ));
  return { bookmarked: actions.bookmarked, onContextMenu, more, dialog: actions.dialog };
}
