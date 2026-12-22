import { useEffect, useLayoutEffect, type CSSProperties } from "react";
import { X } from "lucide-react";
import { ChatView } from "./components/chat/ChatView";
import { RightPanel } from "./components/panel/RightPanel";
import { SearchDialog } from "./components/search/SearchDialog";
import { SettingsDialog } from "./components/settings/SettingsDialog";
import { Sidebar } from "./components/sidebar/Sidebar";
import { SidebarResize } from "./components/sidebar/SidebarResize";
import { type CommandId, commandFor, comboFromEvent } from "./lib/shortcuts";
import { useWindowMinWidth } from "./lib/windowMinWidth";
import { useAi } from "./store/ai";
import { useGit } from "./store/git";
import { useProfile } from "./store/profile";
import { useShortcuts as useShortcutStore } from "./store/shortcuts";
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

  return (
    <div
      className={`app${sidebarOpen ? "" : " sidebar-hidden"}${overviewOpen ? "" : " overview-hidden"}${panelExpanded ? " panel-expanded" : ""}`}
      style={composerMinWidth === null ? undefined : ({ "--composer-min-w": `${composerMinWidth}px` } as CSSProperties)}
    >
      {/* Stays mounted so it can slide in and out. */}
      <div className="sidebar-slot" inert={!sidebarOpen}>
        <Sidebar />
        <SidebarResize />
      </div>
      <ChatView />
      <RightPanel />
      <SearchDialog />
      <SettingsDialog />
      <Toasts />
      <SidebarWidth />
    </div>
  );
}

/** Puts the sidebar's width on the page. A component of its own, so dragging the edge does not render the app. */
function SidebarWidth() {
  const sidebarWidth = useUi((s) => s.sidebarWidth);
  // On <html>, so the stylesheet and the window's minimum width read the same value.
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--sidebar-w", `${sidebarWidth}px`);
  }, [sidebarWidth]);
  useWindowMinWidth();
  return null;
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey && !e.ctrlKey && !e.altKey) return;
      const combo = comboFromEvent(e);
      if (!combo) return;
      const id = commandFor(combo, useShortcutStore.getState().overrides);
      if (!id) return;
      e.preventDefault();
      ACTIONS[id]();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** What each command does. Read from the stores when it runs, so the handler never goes stale. */
const ACTIONS: Record<CommandId, () => void> = {
  search: () => {
    const ui = useUi.getState();
    ui.setSearchOpen(!ui.searchOpen);
  },
  settings: () => {
    const ui = useUi.getState();
    if (ui.settings) ui.closeSettings();
    else ui.openSettings();
  },
  openProject: () => void useWorkspace.getState().openProject(),
  newThread: () => void useWorkspace.getState().createThread(),
  toggleSidebar: () => useUi.getState().toggleSidebar(),
  togglePanel: () => useUi.getState().togglePanel(),
  toggleTerminal: () => {
    const ui = useUi.getState();
    if (ui.panelOpen && ui.panelTab === "terminal") ui.togglePanel();
    else ui.openPanel("terminal");
  },
};

/** Files change outside the app; re-read git state when the window comes back. */
function useRefreshOnFocus() {
  useEffect(() => {
    const onFocus = () => {
      const { activeProjectId, activeWorktreeId } = useWorkspace.getState();
      const rootId = activeWorktreeId ?? activeProjectId;
      if (rootId) void useGit.getState().refresh(rootId);
      void useAi.getState().refreshModels();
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
