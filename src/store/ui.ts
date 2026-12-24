import { create } from "zustand";
import { persist, type PersistStorage } from "zustand/middleware";

export type PanelTab = "changes" | "files" | "terminal";

/** What the Changes tab lists: the whole branch against its base, or only what no commit holds yet. */
export type ChangesScope = "branch" | "uncommitted";

/** The pages of Settings. Each AI provider has one. */
export type SettingsSection =
  | "account"
  | "appearance"
  | "shortcuts"
  | "customActions"
  | "features"
  | "usage"
  | "providers"
  | "git"
  | "mcp";

/** What fills the middle of the window. */
export type MainView = "thread" | "automations" | "bots";

/** The tabs of the Automations view's side panel. */
export type AutomationsTab = "mine" | "upcoming" | "history";

/** Settings > Usage: every token the app counted, or the subscription's limits now. */
export type UsageTab = "all" | "current";

/** A dialog of Settings opened on its own, from where it is wanted. */
export type QuickSheet = { kind: "newAction" } | { kind: "models"; provider: Provider };

import type { UpcomingWindow } from "../lib/automations";
import { DEFAULT_EFFORT } from "../lib/effort";
import { clampPanelWidth, PANEL_DEFAULT } from "../lib/layoutWidth";
import { DEFAULT_MODEL } from "../lib/models";
import { omit } from "../lib/omit";
import { DEFAULT_PERMISSION } from "../lib/permission";
import { moveViews, readView } from "../lib/editorViews";
import { NO_PLACES, type Places, rewritePlaces, step, visit } from "../lib/places";
import { type FoldableSection, toggleFold } from "../lib/slash";
import { rewriteLayouts, showLayout, takeLayout, type ThreadLayout } from "../lib/threadLayouts";
import type { Permission, Provider } from "../lib/types";

const RECENT_MODELS_MAX = 3;

/** Whose side panel is on screen: a thread's, or its folder's while no thread is open. */
export interface LayoutPlace {
  key: string;
  rootId: string;
}

export interface TerminalTab {
  key: string;
  projectId: string;
  title: string;
  /** Typed at its first prompt; the user runs it with Enter. */
  input?: string;
}

interface UiState {
  /** Not persisted: the app starts on the thread. */
  mainView: MainView;
  sidebarOpen: boolean;
  /** Width of the left sidebar in px; dragged from its right edge. */
  sidebarWidth: number;
  panelOpen: boolean;
  panelExpanded: boolean;
  panelWidth: number;
  panelTab: PanelTab;
  overviewOpen: boolean;
  /** The Automations view has a panel of its own, as wide as the thread's. Not persisted. */
  automationsPanelOpen: boolean;
  automationsExpanded: boolean;
  /** The bot whose chat the Bots view's panel has, open or shut. */
  botsPanelBot: string | null;
  botsPanelOpen: boolean;
  botsExpanded: boolean;
  automationsTab: AutomationsTab;
  /** How far ahead the Upcoming tab looks. */
  upcomingWindow: UpcomingWindow;
  search: string | null;
  /** Open terminals across projects; only the active project's are shown. */
  terminals: TerminalTab[];
  activeTerminal: Record<string, string>;
  /** Selected file in the Files tab, per project. */
  selectedFile: Record<string, string | null>;
  /** Most recently opened files first, per project. */
  recentFiles: Record<string, string[]>;
  /** Whether the file tree next to the file viewer is shown. */
  filesTreeOpen: boolean;
  /** Width of the file tree in px; dragged from its left edge. */
  filesTreeWidth: number;
  /** A line to scroll to once the selected file loads, per project. */
  fileLine: Record<string, number | null>;
  /** Back and forward through the files, per project. */
  places: Record<string, Places>;
  changesScope: ChangesScope;
  /** The side panel as each thread left it, by thread id, or by folder id with no thread open. Not persisted. */
  layouts: Record<string, ThreadLayout>;
  /** A file the chat asked the Changes tab to show; `seq` makes repeat requests distinct. */
  diffFocus: { projectId: string; path: string; seq: number } | null;
  /** The ⌘P search dialog. */
  searchOpen: boolean;
  /** The ⌘, settings dialog; `null` when closed. */
  settings: SettingsSection | null;
  usageTab: UsageTab;
  /** The dialog of Settings open without it; `null` when none is. */
  quickSheet: QuickSheet | null;
  /** Model aliases, most recently used first. */
  recentModels: string[];
  /** The last model picked or used; new threads start with it. */
  lastModel: string;
  /** The last effort level picked or used; new threads start with it. */
  lastEffort: string;
  /** The last permission level picked or used; new threads start with it. */
  lastPermission: Permission;
  /** The user confirmed Full access once; it is not asked again. */
  fullAccessAck: boolean;
  /** Names of the skills sent, most recent first. */
  recentSkills: string[];
  /** The `/` list's sections the user folded. */
  foldedSkills: FoldableSection[];
  /** Width of the composer stacked (text on top, controls below), the narrowest it gets, with the chat column's padding. Null while there is no composer. */
  composerMinWidth: number | null;

  /** Back to the thread view, which whatever opens a thread, a folder or the panel does. */
  showThread: () => void;
  /** With the composer in sight, so not behind a panel left expanded. */
  showAutomations: () => void;
  /** With the orchestrator's composer in sight, as `showAutomations`. */
  showBots: () => void;
  /** Opens the Bots view with that bot's chat in its panel. */
  openBotsPanel: (botId: string) => void;
  /** Closes the panel when it has that bot's chat. */
  forgetBotPanel: (botId: string) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  /** The side panel of the view on screen. */
  togglePanel: () => void;
  openAutomationsPanel: (tab: AutomationsTab) => void;
  setUpcomingWindow: (window: UpcomingWindow) => void;
  toggleExpanded: () => void;
  /** Gives the chat its room back from an expanded panel, which stays open. */
  shrinkPanel: () => void;
  setPanelWidth: (width: number) => void;
  openPanel: (tab: PanelTab) => void;
  /** Saves the panel under the place left and shows that of the one entered; with none entered only saves. */
  switchLayout: (from: LayoutPlace | null, to: LayoutPlace | null) => void;
  /** Gives a thread about to open the panel on screen, so opening it changes nothing. */
  keepLayout: (to: LayoutPlace) => void;
  forgetLayouts: (keys: string[]) => void;
  setChangesScope: (scope: ChangesScope) => void;
  /** Opens the side panel on Changes, on the uncommitted files, with this file's diff expanded. */
  openDiff: (projectId: string, path: string) => void;
  toggleOverview: () => void;
  setSearch: (search: string | null) => void;
  addTerminal: (projectId: string, input?: string) => void;
  /** Opens a shell for the folder only when it has none. */
  ensureTerminal: (projectId: string) => void;
  closeTerminal: (key: string) => void;
  /** Closes the terminals of removed folders and drops what was kept about them. */
  forgetFolders: (rootIds: string[]) => void;
  selectTerminal: (projectId: string, key: string) => void;
  selectFile: (projectId: string, path: string | null, line?: number) => void;
  clearFileLine: (projectId: string) => void;
  /** Back (-1) or forward (1) to a place visited before. */
  travel: (projectId: string, delta: -1 | 1) => void;
  setSearchOpen: (open: boolean) => void;
  openSettings: (section?: SettingsSection) => void;
  closeSettings: () => void;
  setSettingsSection: (section: SettingsSection) => void;
  setUsageTab: (tab: UsageTab) => void;
  openQuickSheet: (sheet: QuickSheet) => void;
  closeQuickSheet: () => void;
  /** Opens Settings > Usage on Current. */
  openCurrentUsage: () => void;
  touchModel: (model: string) => void;
  touchEffort: (effort: string) => void;
  touchPermission: (permission: Permission) => void;
  acknowledgeFullAccess: () => void;
  setRecentSkills: (names: string[]) => void;
  toggleSkillSection: (section: FoldableSection) => void;
  setComposerMinWidth: (width: number | null) => void;
  forgetFile: (projectId: string, path: string) => void;
  renameFile: (projectId: string, from: string, to: string) => void;
  toggleFilesTree: () => void;
  setFilesTreeWidth: (width: number) => void;
}

let terminalSeq = 0;
let diffSeq = 0;

export const SIDEBAR_DEFAULT = 280;
export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 480;
export const FILES_TREE_DEFAULT = 240;
export const FILES_TREE_MIN = 180;
export const FILES_TREE_MAX = 480;
/** What the file viewer keeps beside the tree. With the tree's minimum it fits in the panel's. */
export const FILES_VIEWER_MIN = 200;
const RECENT_MAX = 12;

const SAVE_MS = 250;

/**
 * localStorage, written at most every `SAVE_MS`: dragging an edge changes the state for every
 * pixel, and each write blocks the page. A single change is saved at once, so quitting keeps it.
 */
function throttledStorage<T>(): PersistStorage<T> {
  let busy = false;
  let waiting: (() => void) | null = null;
  const save = (write: () => void) => {
    if (busy) {
      waiting = write;
      return;
    }
    write();
    busy = true;
    window.setTimeout(() => {
      busy = false;
      const next = waiting;
      waiting = null;
      if (next) save(next);
    }, SAVE_MS);
  };
  return {
    getItem: (name) => JSON.parse(localStorage.getItem(name) ?? "null"),
    setItem: (name, value) => save(() => localStorage.setItem(name, JSON.stringify(value))),
    removeItem: (name) => localStorage.removeItem(name),
  };
}

export const useUi = create<UiState>()(
  persist(
    (set, get) => ({
      mainView: "thread",
      sidebarOpen: true,
      sidebarWidth: SIDEBAR_DEFAULT,
      panelOpen: false,
      panelExpanded: false,
      panelWidth: PANEL_DEFAULT,
      panelTab: "changes",
      overviewOpen: true,
      automationsPanelOpen: false,
      automationsExpanded: false,
      botsPanelBot: null,
      botsPanelOpen: false,
      botsExpanded: false,
      automationsTab: "mine",
      upcomingWindow: "week",
      search: null,
      terminals: [],
      activeTerminal: {},
      selectedFile: {},
      recentFiles: {},
      filesTreeOpen: true,
      filesTreeWidth: FILES_TREE_DEFAULT,
      fileLine: {},
      places: {},
      changesScope: "branch",
      layouts: {},
      diffFocus: null,
      searchOpen: false,
      settings: null,
      usageTab: "all",
      quickSheet: null,
      recentModels: [DEFAULT_MODEL],
      lastModel: DEFAULT_MODEL,
      lastEffort: DEFAULT_EFFORT,
      lastPermission: DEFAULT_PERMISSION,
      fullAccessAck: false,
      recentSkills: [],
      foldedSkills: [],
      composerMinWidth: null,

      showThread: () => set({ mainView: "thread" }),
      showAutomations: () => set({ mainView: "automations", automationsExpanded: false }),
      showBots: () => set({ mainView: "bots", botsExpanded: false }),
      openBotsPanel: (botsPanelBot) =>
        set((s) => ({ mainView: "bots", botsPanelBot, botsPanelOpen: true, botsExpanded: s.botsExpanded && s.botsPanelOpen })),
      forgetBotPanel: (botId) => set((s) => (s.botsPanelBot === botId ? { botsPanelBot: null, botsPanelOpen: false } : s)),
      toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
      setSidebarWidth: (width) => set({ sidebarWidth: Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width))) }),
      togglePanel: () =>
        set((s) => {
          // Without a bot picked there is no chat to show.
          if (s.mainView === "bots") return s.botsPanelBot ? { botsPanelOpen: !s.botsPanelOpen } : s;
          return s.mainView === "automations" ? { automationsPanelOpen: !s.automationsPanelOpen } : { panelOpen: !s.panelOpen };
        }),
      // One left expanded and shut opens beside the view, not over it.
      openAutomationsPanel: (automationsTab) =>
        set((s) => ({ automationsPanelOpen: true, automationsTab, automationsExpanded: s.automationsExpanded && s.automationsPanelOpen })),
      setUpcomingWindow: (upcomingWindow) => set({ upcomingWindow }),
      toggleExpanded: () =>
        set((s) => {
          if (s.mainView === "bots") return { botsExpanded: !s.botsExpanded };
          return s.mainView === "automations" ? { automationsExpanded: !s.automationsExpanded } : { panelExpanded: !s.panelExpanded };
        }),
      shrinkPanel: () => set({ panelExpanded: false }),
      setPanelWidth: (width) => set({ panelWidth: clampPanelWidth(width) }),
      // Arriving on Changes from somewhere else starts on the whole branch again.
      openPanel: (tab) =>
        set((s) => ({
          mainView: "thread",
          panelOpen: true,
          panelTab: tab,
          changesScope: tab === "changes" && (!s.panelOpen || s.panelTab !== "changes") ? "branch" : s.changesScope,
        })),
      setChangesScope: (changesScope) => set({ changesScope }),
      switchLayout: (from, to) =>
        set((s) => {
          const layouts = from ? { ...s.layouts, [from.key]: takeLayout(s, from.rootId) } : s.layouts;
          if (!to) return { layouts };
          // A diff asked for and not shown yet belongs to the thread left.
          return { layouts, ...showLayout(s, to.rootId, layouts[to.key]), diffFocus: null };
        }),
      keepLayout: (to) => set((s) => ({ layouts: { ...s.layouts, [to.key]: takeLayout(s, to.rootId) } })),
      forgetLayouts: (keys) => set((s) => ({ layouts: omit(s.layouts, keys) })),
      openDiff: (projectId, path) => {
        diffSeq += 1;
        set({ mainView: "thread", panelOpen: true, panelTab: "changes", changesScope: "uncommitted", diffFocus: { projectId, path, seq: diffSeq } });
      },
      toggleOverview: () => set((s) => ({ overviewOpen: !s.overviewOpen })),
      setSearch: (search) => set({ search }),

      addTerminal: (projectId, input) => {
        terminalSeq += 1;
        const count = get().terminals.filter((t) => t.projectId === projectId).length;
        const tab: TerminalTab = {
          key: `term-${Date.now()}-${terminalSeq}`,
          projectId,
          title: count === 0 ? "Terminal" : `Terminal ${count + 1}`,
          input,
        };
        set((s) => ({
          mainView: "thread",
          terminals: [...s.terminals, tab],
          activeTerminal: { ...s.activeTerminal, [projectId]: tab.key },
          panelOpen: true,
          panelTab: "terminal",
        }));
      },
      ensureTerminal: (projectId) => {
        if (!get().terminals.some((t) => t.projectId === projectId)) get().addTerminal(projectId);
      },
      closeTerminal: (key) =>
        set((s) => {
          const tab = s.terminals.find((t) => t.key === key);
          const terminals = s.terminals.filter((t) => t.key !== key);
          if (!tab) return { terminals };
          const remaining = terminals.filter((t) => t.projectId === tab.projectId);
          return {
            terminals,
            activeTerminal: {
              ...s.activeTerminal,
              [tab.projectId]: remaining[remaining.length - 1]?.key ?? "",
            },
          };
        }),
      forgetFolders: (rootIds) =>
        set((s) => ({
          terminals: s.terminals.filter((t) => !rootIds.includes(t.projectId)),
          activeTerminal: omit(s.activeTerminal, rootIds),
          selectedFile: omit(s.selectedFile, rootIds),
          recentFiles: omit(s.recentFiles, rootIds),
          fileLine: omit(s.fileLine, rootIds),
          places: omit(s.places, rootIds),
          layouts: Object.fromEntries(Object.entries(s.layouts).filter(([, l]) => !rootIds.includes(l.rootId))),
          diffFocus: s.diffFocus && rootIds.includes(s.diffFocus.projectId) ? null : s.diffFocus,
        })),
      selectTerminal: (projectId, key) => set((s) => ({ activeTerminal: { ...s.activeTerminal, [projectId]: key } })),

      selectFile: (projectId, path, line) =>
        set((s) => {
          const recent = s.recentFiles[projectId] ?? [];
          const recentFiles = path
            ? { ...s.recentFiles, [projectId]: [path, ...recent.filter((p) => p !== path)].slice(0, RECENT_MAX) }
            : s.recentFiles;
          let places = s.places;
          const current = s.selectedFile[projectId];
          // Picking the open file again moves nowhere, so what is ahead stays.
          if (path && (path !== current || line !== undefined)) {
            // A file that never showed its text (binary, gone) has no line to come back to.
            const left = current ? readView(projectId, current)?.line : undefined;
            const from = current && left !== undefined ? { path: current, line: left } : null;
            const to = { path, line: line ?? readView(projectId, path)?.line ?? 1 };
            places = { ...places, [projectId]: visit(places[projectId] ?? NO_PLACES, from, to) };
          }
          return {
            selectedFile: { ...s.selectedFile, [projectId]: path },
            fileLine: { ...s.fileLine, [projectId]: line ?? null },
            recentFiles,
            places,
          };
        }),
      clearFileLine: (projectId) => set((s) => ({ fileLine: { ...s.fileLine, [projectId]: null } })),
      travel: (projectId, delta) =>
        set((s) => {
          const current = s.selectedFile[projectId] ?? null;
          const left = current ? readView(projectId, current)?.line : undefined;
          const next = step(s.places[projectId] ?? NO_PLACES, delta, current, left);
          const place = next?.list[next.index];
          if (!next || !place) return {};
          // Left where it was, the file comes back with its exact scroll; else it jumps.
          const line = readView(projectId, place.path)?.line === place.line ? null : place.line;
          return {
            places: { ...s.places, [projectId]: next },
            selectedFile: { ...s.selectedFile, [projectId]: place.path },
            fileLine: { ...s.fileLine, [projectId]: line },
          };
        }),
      // Search and Settings lie on the same layer, so opening one closes the other.
      setSearchOpen: (open) => set(open ? { searchOpen: true, settings: null } : { searchOpen: false }),
      // Arriving on the Usage page starts on All.
      openSettings: (section = "account") => set({ settings: section, usageTab: "all", searchOpen: false }),
      closeSettings: () => set({ settings: null }),
      setSettingsSection: (section) => set((s) => (s.settings === section ? {} : { settings: section, usageTab: "all" })),
      setUsageTab: (usageTab) => set({ usageTab }),
      openQuickSheet: (quickSheet) => set({ quickSheet }),
      closeQuickSheet: () => set({ quickSheet: null }),
      openCurrentUsage: () => set({ settings: "usage", usageTab: "current" }),
      touchModel: (model) =>
        set((s) => ({
          lastModel: model,
          recentModels: [model, ...s.recentModels.filter((m) => m !== model)].slice(0, RECENT_MODELS_MAX),
        })),
      touchEffort: (effort) => set({ lastEffort: effort }),
      touchPermission: (permission) => set({ lastPermission: permission }),
      acknowledgeFullAccess: () => set({ fullAccessAck: true }),
      setRecentSkills: (recentSkills) => set({ recentSkills }),
      toggleSkillSection: (section) => set((s) => ({ foldedSkills: toggleFold(s.foldedSkills, section) })),
      setComposerMinWidth: (composerMinWidth) => set({ composerMinWidth }),
      forgetFile: (projectId, path) => {
        moveViews(projectId, path, null);
        const gone = (p: string) => p === path || p.startsWith(`${path}/`);
        const kept = (p: string) => (gone(p) ? null : p);
        set((s) => ({
          recentFiles: {
            ...s.recentFiles,
            [projectId]: (s.recentFiles[projectId] ?? []).filter((p) => !gone(p)),
          },
          places: {
            ...s.places,
            [projectId]: rewritePlaces(s.places[projectId] ?? NO_PLACES, kept),
          },
          layouts: rewriteLayouts(s.layouts, projectId, kept),
        }));
      },
      renameFile: (projectId, from, to) => {
        moveViews(projectId, from, to);
        const renamed = (p: string) => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
        set((s) => {
          const open = s.selectedFile[projectId];
          return {
            recentFiles: { ...s.recentFiles, [projectId]: (s.recentFiles[projectId] ?? []).map(renamed) },
            places: { ...s.places, [projectId]: rewritePlaces(s.places[projectId] ?? NO_PLACES, renamed) },
            layouts: rewriteLayouts(s.layouts, projectId, renamed),
            // Here too, so nothing is recorded under the old name.
            selectedFile: open ? { ...s.selectedFile, [projectId]: renamed(open) } : s.selectedFile,
          };
        });
      },
      toggleFilesTree: () => set((s) => ({ filesTreeOpen: !s.filesTreeOpen })),
      setFilesTreeWidth: (width) =>
        set({ filesTreeWidth: Math.round(Math.min(FILES_TREE_MAX, Math.max(FILES_TREE_MIN, width))) }),
    }),
    {
      name: "tiny-coder:ui",
      version: 3,
      storage: throttledStorage(),
      // Terminals are live processes and the side panel starts closed; never restore them.
      partialize: (s) => ({
        sidebarOpen: s.sidebarOpen,
        sidebarWidth: s.sidebarWidth,
        panelWidth: s.panelWidth,
        panelTab: s.panelTab,
        overviewOpen: s.overviewOpen,
        upcomingWindow: s.upcomingWindow,
        recentFiles: s.recentFiles,
        filesTreeOpen: s.filesTreeOpen,
        filesTreeWidth: s.filesTreeWidth,
        recentModels: s.recentModels,
        lastModel: s.lastModel,
        lastEffort: s.lastEffort,
        lastPermission: s.lastPermission,
        fullAccessAck: s.fullAccessAck,
        recentSkills: s.recentSkills,
        foldedSkills: s.foldedSkills,
      }),
      migrate: (persisted) => {
        const { panelOpen: _open, panelExpanded: _expanded, showDone: _showDone, ...rest } = (persisted ?? {}) as Record<string, unknown>;
        return rest as unknown as UiState;
      },
      // A width saved under an older minimum comes back within today's.
      merge: (persisted, current) => {
        const state = { ...current, ...(persisted as Partial<UiState> | undefined) };
        return { ...state, panelWidth: clampPanelWidth(state.panelWidth) };
      },
    },
  ),
);
