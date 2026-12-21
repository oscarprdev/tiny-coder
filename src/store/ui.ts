import { create } from "zustand";
import { persist } from "zustand/middleware";

export type PanelTab = "changes" | "files" | "terminal";

export interface TerminalTab {
  key: string;
  projectId: string;
  title: string;
}

interface UiState {
  sidebarOpen: boolean;
  panelOpen: boolean;
  panelExpanded: boolean;
  panelWidth: number;
  panelTab: PanelTab;
  overviewOpen: boolean;
  showDone: boolean;
  search: string | null;
  /** Open terminals across projects; only the active project's are shown. */
  terminals: TerminalTab[];
  activeTerminal: Record<string, string>;
  /** Selected file in the Files tab, per project. */
  selectedFile: Record<string, string | null>;

  toggleSidebar: () => void;
  togglePanel: () => void;
  toggleExpanded: () => void;
  setPanelWidth: (width: number) => void;
  openPanel: (tab: PanelTab) => void;
  toggleOverview: () => void;
  toggleShowDone: () => void;
  setSearch: (search: string | null) => void;
  addTerminal: (projectId: string) => void;
  closeTerminal: (key: string) => void;
  selectTerminal: (projectId: string, key: string) => void;
  selectFile: (projectId: string, path: string | null) => void;
}

let terminalSeq = 0;

export const PANEL_MIN = 380;
export const PANEL_MAX = 1100;

export const useUi = create<UiState>()(
  persist(
    (set, get) => ({
      sidebarOpen: true,
      panelOpen: true,
      panelExpanded: false,
      panelWidth: 560,
      panelTab: "changes",
      overviewOpen: true,
      showDone: false,
      search: null,
      terminals: [],
      activeTerminal: {},
      selectedFile: {},

      toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
      togglePanel: () => set((s) => ({ panelOpen: !s.panelOpen })),
      toggleExpanded: () => set((s) => ({ panelExpanded: !s.panelExpanded, panelOpen: true })),
      setPanelWidth: (width) => set({ panelWidth: Math.min(PANEL_MAX, Math.max(PANEL_MIN, width)) }),
      openPanel: (tab) => set({ panelOpen: true, panelTab: tab }),
      toggleOverview: () => set((s) => ({ overviewOpen: !s.overviewOpen })),
      toggleShowDone: () => set((s) => ({ showDone: !s.showDone })),
      setSearch: (search) => set({ search }),

      addTerminal: (projectId) => {
        terminalSeq += 1;
        const count = get().terminals.filter((t) => t.projectId === projectId).length;
        const tab: TerminalTab = {
          key: `term-${Date.now()}-${terminalSeq}`,
          projectId,
          title: count === 0 ? "Terminal" : `Terminal ${count + 1}`,
        };
        set((s) => ({
          terminals: [...s.terminals, tab],
          activeTerminal: { ...s.activeTerminal, [projectId]: tab.key },
          panelOpen: true,
          panelTab: "terminal",
        }));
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
      selectTerminal: (projectId, key) => set((s) => ({ activeTerminal: { ...s.activeTerminal, [projectId]: key } })),
      selectFile: (projectId, path) => set((s) => ({ selectedFile: { ...s.selectedFile, [projectId]: path } })),
    }),
    {
      name: "tiny-coder:ui",
      // Terminals are live processes; never restore them.
      partialize: (s) => ({
        sidebarOpen: s.sidebarOpen,
        panelOpen: s.panelOpen,
        panelExpanded: s.panelExpanded,
        panelWidth: s.panelWidth,
        panelTab: s.panelTab,
        overviewOpen: s.overviewOpen,
        showDone: s.showDone,
      }),
    },
  ),
);
