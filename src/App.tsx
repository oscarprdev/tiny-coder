import { useEffect } from "react";
import { X } from "lucide-react";
import { ChatView } from "./components/chat/ChatView";
import { RightPanel } from "./components/panel/RightPanel";
import { Sidebar } from "./components/sidebar/Sidebar";
import { useGit } from "./store/git";
import { useToasts } from "./store/toasts";
import { useUi } from "./store/ui";
import { useWorkspace } from "./store/workspace";

export function App() {
  const load = useWorkspace((s) => s.load);
  const sidebarOpen = useUi((s) => s.sidebarOpen);

  useEffect(() => {
    void load();
  }, [load]);

  useShortcuts();
  useRefreshOnFocus();

  return (
    <div className="app">
      {sidebarOpen && <Sidebar />}
      <ChatView />
      <RightPanel />
      <Toasts />
    </div>
  );
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey) return;
      const key = e.key.toLowerCase();
      const ui = useUi.getState();
      const ws = useWorkspace.getState();
      if (key === "o" && !e.shiftKey) {
        e.preventDefault();
        void ws.openProject();
      } else if (key === "n" && !e.shiftKey) {
        e.preventDefault();
        void ws.createThread();
      } else if (key === "b" && e.altKey) {
        e.preventDefault();
        ui.togglePanel();
      } else if (key === "b") {
        e.preventDefault();
        ui.toggleSidebar();
      } else if (key === "j") {
        e.preventDefault();
        if (ui.panelOpen && ui.panelTab === "terminal") ui.togglePanel();
        else ui.openPanel("terminal");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** Files change outside the app; re-read git state when the window comes back. */
function useRefreshOnFocus() {
  useEffect(() => {
    const onFocus = () => {
      const projectId = useWorkspace.getState().activeProjectId;
      if (projectId) void useGit.getState().refresh(projectId);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
}

function Toasts() {
  const toasts = useToasts((s) => s.toasts);
  const dismiss = useToasts((s) => s.dismiss);
  if (toasts.length === 0) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="toast">
          <span>{t.message}</span>
          <button type="button" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
