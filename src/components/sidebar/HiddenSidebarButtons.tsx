import { PanelLeft, SquarePen } from "lucide-react";
import { useShortcutLabel } from "../../store/shortcuts";
import { useUi } from "../../store/ui";
import { isWorking, useActiveProject, useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";

/** What a main view's topbar has beside the traffic lights while the sidebar is hidden. */
export function HiddenSidebarButtons() {
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const createThread = useWorkspace((s) => s.createThread);
  const project = useActiveProject();
  const anyWorking = useWorkspace((s) => s.threads.some((t) => isWorking(s, t.id)));
  const sidebarKey = useShortcutLabel("toggleSidebar");
  const newThreadKey = useShortcutLabel("newThread");

  if (sidebarOpen) return null;
  return (
    <>
      <div className="traffic-light-space" data-tauri-drag-region />
      <div className="round-group">
        <IconButton label="Show sidebar" shortcut={sidebarKey} className="icon-btn-round" onClick={toggleSidebar}>
          <PanelLeft size={16} />
          {anyWorking && <span className="activity-dot" aria-label="A thread is working" />}
        </IconButton>
        <IconButton label="New thread" shortcut={newThreadKey} className="icon-btn-round" disabled={!project} onClick={() => void createThread()}>
          <SquarePen size={16} />
        </IconButton>
      </div>
    </>
  );
}
