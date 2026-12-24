/** Each thread's own side panel: what is saved of the one left and shown of the one entered. No DOM. */

import type { ChangesScope, PanelTab } from "../store/ui";

export interface ThreadLayout {
  /** The folder it was shown in. */
  rootId: string;
  panelOpen: boolean;
  panelExpanded: boolean;
  panelTab: PanelTab;
  changesScope: ChangesScope;
  file: string | null;
  terminal: string | undefined;
}

/** The layout on screen, as the UI store has it: files and terminals by folder. */
export interface ShownLayout {
  panelOpen: boolean;
  panelExpanded: boolean;
  panelTab: PanelTab;
  changesScope: ChangesScope;
  selectedFile: Record<string, string | null>;
  activeTerminal: Record<string, string>;
  fileLine: Record<string, number | null>;
}

export function takeLayout(ui: ShownLayout, rootId: string): ThreadLayout {
  const { panelOpen, panelExpanded, panelTab, changesScope } = ui;
  return {
    rootId,
    panelOpen,
    panelExpanded,
    panelTab,
    changesScope,
    file: ui.selectedFile[rootId] ?? null,
    terminal: ui.activeTerminal[rootId],
  };
}

/** What to set to show `layout` in a folder; without one, the panel of a thread not opened before. */
export function showLayout(ui: ShownLayout, rootId: string, layout: ThreadLayout | undefined): ShownLayout {
  const terminal = layout?.terminal;
  return {
    panelOpen: layout?.panelOpen ?? false,
    panelExpanded: layout?.panelExpanded ?? false,
    panelTab: layout?.panelTab ?? ui.panelTab,
    changesScope: layout?.changesScope ?? "branch",
    selectedFile: { ...ui.selectedFile, [rootId]: layout?.file ?? null },
    activeTerminal: terminal ? { ...ui.activeTerminal, [rootId]: terminal } : ui.activeTerminal,
    // A jump still pending was to a line of the other thread's file.
    fileLine: { ...ui.fileLine, [rootId]: null },
  };
}

/** Renames the files of a folder's layouts, and drops those `map` gives null for. */
export function rewriteLayouts(
  layouts: Record<string, ThreadLayout>,
  rootId: string,
  map: (path: string) => string | null,
): Record<string, ThreadLayout> {
  return Object.fromEntries(
    Object.entries(layouts).map(([key, layout]) => [
      key,
      layout.rootId === rootId && layout.file !== null ? { ...layout, file: map(layout.file) } : layout,
    ]),
  );
}
