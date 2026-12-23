import { HiddenSidebarButtons } from "../sidebar/HiddenSidebarButtons";

/** The main view of the automations, a peer of the chat. */
export function AutomationWorkspace() {
  return (
    <main className="chat">
      <header className="chat-topbar" data-tauri-drag-region>
        <HiddenSidebarButtons />
        <div className="chat-title" data-tauri-drag-region>
          <span data-tauri-drag-region>Automations</span>
        </div>
      </header>
    </main>
  );
}
