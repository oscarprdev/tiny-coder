import { Channel } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, type CSSProperties } from "react";
import { AutomationsPanel } from "./components/automations/AutomationsPanel";
import { AutomationWorkspace } from "./components/automations/AutomationWorkspace";
import { BotsPanel } from "./components/bots/BotsPanel";
import { BotsWorkspace } from "./components/bots/BotsWorkspace";
import { ChatView } from "./components/chat/ChatView";
import { Dialogs } from "./components/Dialogs";
import { RightPanel } from "./components/panel/RightPanel";
import { Sidebar } from "./components/sidebar/Sidebar";
import { SidebarResize } from "./components/sidebar/SidebarResize";
import { Toasts } from "./components/ui/Toasts";
import { gitUnwatch, gitWatch } from "./lib/commands";
import { WORKSPACE_MIN } from "./lib/layoutWidth";
import { type CommandId, commandFor, comboFromEvent } from "./lib/shortcuts";
import { useWindowMinWidth } from "./lib/windowMinWidth";
import { useAi } from "./store/ai";
import { useAutomations } from "./store/automations";
import { useBots } from "./store/bots";
import { isNotRepo, useGit } from "./store/git";
import { useProfile } from "./store/profile";
import { usePullDialog } from "./store/pullDialog";
import type { ConnectionStatus } from "./lib/types";
import { CONNECTIONS, useGithub, useGitlab } from "./store/connections";
import { usePulls } from "./store/pulls";
import { useShortcuts as useShortcutStore } from "./store/shortcuts";
import { useTemplateRegistration } from "./store/templateRegistration";
import { type PanelTab, useUi } from "./store/ui";
import { useWorkspace } from "./store/workspace";

export function App() {
  const load = useWorkspace((s) => s.load);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const mainView = useUi((s) => s.mainView);
  const panelExpanded = useUi((s) => {
    if (s.mainView === "bots") return s.botsExpanded && s.botsPanelOpen;
    return s.mainView === "automations" ? s.automationsExpanded && s.automationsPanelOpen : s.panelExpanded && s.panelOpen;
  });
  // What the panel leaves the middle: the chat, the Automations or the Bots view, and the overview column.
  const overviewOpen = useUi((s) => s.overviewOpen);
  const middleMinWidth = useUi((s) => (s.mainView === "thread" ? s.composerMinWidth : WORKSPACE_MIN));

  useEffect(() => {
    void load();
    void useProfile.getState().load();
    void useAi.getState().load();
    void useGithub.getState().load();
    void useGitlab.getState().load();
    void useAutomations.getState().load();
    void useBots.getState().load();
  }, [load]);

  useShortcuts();
  useRefreshOnFocus();
  useReloadOnConnection();

  return (
    <div
      className={`app${sidebarOpen ? "" : " sidebar-hidden"}${overviewOpen ? "" : " overview-hidden"}${panelExpanded ? " panel-expanded" : ""}`}
      style={middleMinWidth === null ? undefined : ({ "--composer-min-w": `${middleMinWidth}px` } as CSSProperties)}
    >
      {/* Stays mounted so it can slide in and out. */}
      <div className="sidebar-slot" inert={!sidebarOpen}>
        <Sidebar />
        <SidebarResize />
      </div>
      {mainView === "automations" ? <AutomationWorkspace /> : mainView === "bots" ? <BotsWorkspace /> : <ChatView />}
      <RightPanel />
      <AutomationsPanel />
      <BotsPanel />
      <Dialogs />
      <Toasts />
      <SidebarWidth />
      <RepoWatch />
      <TemplateRegistration />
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

/** A component of its own, so another project does not render the app. */
function TemplateRegistration() {
  useTemplateRegistration();
  return null;
}

/** The watcher's calls, in order: a late one must not replace the folder that came after it. */
let watching: Promise<unknown> = Promise.resolve();

/**
 * Has Rust watch the folder on screen, so its changes show as they happen. A component of its own,
 * so another folder does not render the app.
 */
function RepoWatch() {
  const rootId = useWorkspace((s) => s.activeWorktreeId ?? s.activeProjectId);
  // Nothing to watch until git read the folder, nor without a repository.
  const isRepo = useGit((s) => {
    const git = rootId ? s.byProject[rootId] : undefined;
    return !!git && !isNotRepo(git) && (git.overview !== null || git.error !== null);
  });

  useEffect(() => {
    if (!rootId || !isRepo) return;
    let current = true;
    const changed = () => {
      if (current) useGit.getState().refreshChanged(rootId);
    };
    const onChange = new Channel<null>();
    onChange.onmessage = changed;
    watching = watching
      .then(() => gitWatch(rootId, onChange))
      // What changed between the last read and the watch.
      .then(changed)
      // Without a watch, coming back to the window still reads.
      .catch((e) => console.warn("watch failed", e));
    return () => {
      current = false;
      watching = watching.then(gitUnwatch).catch((e) => console.warn("unwatch failed", e));
    };
  }, [rootId, isRepo]);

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
      // Nothing moves behind Settings: only what closes it or takes its place. Behind one of its
      // dialogs on its own, only Settings opens, over it.
      const { settings, quickSheet, mainView } = useUi.getState();
      // The rest would act on what is out of sight.
      if (mainView !== "thread" && !ANYWHERE.includes(id)) return;
      const { open, report, template } = useAutomations.getState();
      if ((quickSheet || open || report || template || useBots.getState().form) && id !== "settings") return;
      if (settings && id !== "settings" && id !== "search") return;
      ACTIONS[id]();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** The commands that also run outside the thread view. */
const ANYWHERE: CommandId[] = [
  "search",
  "settings",
  "openProject",
  "newThread",
  "toggleSidebar",
  "togglePanel",
  "openAutomations",
];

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
  openAutomations: () => useUi.getState().showAutomations(),
  newThread: () => void useWorkspace.getState().createThread(),
  toggleSidebar: () => useUi.getState().toggleSidebar(),
  togglePanel: () => useUi.getState().togglePanel(),
  toggleTerminal: () => togglePanelTab("terminal"),
  toggleChanges: () => {
    const { activeProjectId, activeWorktreeId } = useWorkspace.getState();
    const rootId = activeWorktreeId ?? activeProjectId;
    const git = rootId ? useGit.getState().byProject[rootId] : undefined;
    // Without a repository the tab is disabled, and so is its shortcut.
    if (git && isNotRepo(git)) return;
    togglePanelTab("changes");
  },
  toggleFiles: () => togglePanelTab("files"),
  goBack: () => travel(-1),
  goForward: () => travel(1),
};

/** Through the files visited, only while the Files tab shows and no dialog covers it. */
function travel(delta: -1 | 1) {
  const ui = useUi.getState();
  // Moving would focus the editor behind the dialog.
  if (ui.searchOpen || usePullDialog.getState().open) return;
  const { activeProjectId, activeWorktreeId } = useWorkspace.getState();
  const rootId = activeWorktreeId ?? activeProjectId;
  if (rootId && ui.panelOpen && ui.panelTab === "files") ui.travel(rootId, delta);
}

/** Shows a tab of the side panel, or hides the panel when that tab is the one showing. */
function togglePanelTab(tab: PanelTab) {
  const ui = useUi.getState();
  if (ui.panelOpen && ui.panelTab === tab) ui.togglePanel();
  else ui.openPanel(tab);
}

/** Connecting or disconnecting a forge changes what its folders are and what they show. */
function useReloadOnConnection() {
  useEffect(() => {
    const key = ({ state, host, login, method }: ConnectionStatus) => `${state}:${host}:${login}:${method}`;
    const stops = Object.values(CONNECTIONS).map((connection) =>
      connection.subscribe((state, before) => {
        if (!state.status || !before.status || key(state.status) === key(before.status)) return;
        const git = useGit.getState();
        const pulls = usePulls.getState();
        for (const id of Object.keys(git.byProject)) void git.refreshOverview(id);
        for (const id of Object.keys(pulls.byRoot)) void pulls.reload(id);
        for (const id of Object.keys(pulls.merged)) void pulls.checkMerged(id, true);
      }),
    );
    return () => stops.forEach((stop) => stop());
  }, []);
}

/** Files change outside the app; re-read git state when the window comes back. */
function useRefreshOnFocus() {
  useEffect(() => {
    const onFocus = () => {
      const { activeProjectId, activeWorktreeId } = useWorkspace.getState();
      const rootId = activeWorktreeId ?? activeProjectId;
      if (rootId) void useGit.getState().refresh(rootId);
      usePulls.getState().recheckMerged();
      void useAi.getState().refreshModels();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
}
