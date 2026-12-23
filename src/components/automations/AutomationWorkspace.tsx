import { useAutomations } from "../../store/automations";
import { useWorkspace } from "../../store/workspace";
import { HiddenSidebarButtons } from "../sidebar/HiddenSidebarButtons";
import { AutomationList } from "./AutomationList";
import { AutomationPane } from "./AutomationPane";
import { useMinute } from "./parts";

/** The main view of the automations, a peer of the chat. */
export function AutomationWorkspace() {
  const openForm = useAutomations((s) => s.openForm);
  const hasProject = useWorkspace((s) => s.projects.length > 0);
  // The empty view has its own button.
  const empty = useAutomations((s) => s.list?.length === 0);
  const now = useMinute();

  return (
    <main className="automations">
      <header className="chat-topbar" data-tauri-drag-region>
        <HiddenSidebarButtons />
        <div className="chat-title" data-tauri-drag-region>
          <span data-tauri-drag-region>Automations</span>
        </div>
        <div className="flex-1" data-tauri-drag-region />
        {hasProject && !empty && (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => openForm(null)}>
            New automation
          </button>
        )}
      </header>
      <div className="automations-body">
        <AutomationList now={now} />
        <AutomationPane now={now} />
      </div>
    </main>
  );
}
