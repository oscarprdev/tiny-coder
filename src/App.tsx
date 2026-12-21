import { useEffect, type CSSProperties } from "react";
import { X } from "lucide-react";
import { ChatView } from "./components/chat/ChatView";
import { RightPanel } from "./components/panel/RightPanel";
import { SearchDialog } from "./components/search/SearchDialog";
import { SettingsDialog } from "./components/settings/SettingsDialog";
import { Sidebar } from "./components/sidebar/Sidebar";
import { useWindowMinWidth } from "./lib/windowMinWidth";
import { useAi } from "./store/ai";
import { useGit } from "./store/git";
import { useProfile } from "./store/profile";
import { useToasts } from "./store/toasts";
import { useUi } from "./store/ui";
import { useWorkspace } from "./store/workspace";

export function App() {
  const load = useWorkspace((s) => s.load);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const panelExpanded = useUi((s) => s.panelExpanded && s.panelOpen);
  const overviewOpen = useUi((s) => s.overviewOpen);
  const composerMinWidth = useUi((s) => s.composerMinWidth);

  useEffect(() => {
    void load();
    void useProfile.getState().load();
    void useAi.getState().load();
  }, [load]);

  useShortcuts();
  useRefreshOnFocus();
  useWindowMinWidth();

  return (
    <div
      className={`app${sidebarOpen ? "" : " sidebar-hidden"}${overviewOpen ? "" : " overview-hidden"}${panelExpanded ? " panel-expanded" : ""}`}
      style={composerMinWidth === null ? undefined : ({ "--composer-min-w": `${composerMinWidth}px` } as CSSProperties)}
    >
      {/* Stays mounted so it can slide in and out. */}
      <div className="sidebar-slot" inert={!sidebarOpen}>
        <Sidebar />
      </div>
      <ChatView />
      <RightPanel />
      <SearchDialog />
      <SettingsDialog />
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
      if (key === "p" && !e.shiftKey) {
        e.preventDefault();
        ui.setSearchOpen(!ui.searchOpen);
      } else if (key === "," && !e.shiftKey) {
        e.preventDefault();
        if (ui.settings) ui.closeSettings();
        else ui.openSettings();
      } else if (key === "o" && !e.shiftKey) {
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
      const { activeProjectId, activeWorktreeId } = useWorkspace.getState();
      const rootId = activeWorktreeId ?? activeProjectId;
      if (rootId) void useGit.getState().refresh(rootId);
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
        <div key={t.id} className={`toast${t.closing ? " is-closing" : ""}`}>
          <span>{t.message}</span>
          <button type="button" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
