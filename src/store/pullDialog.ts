import { create } from "zustand";

export type PullTab = "description" | "messages" | "commits" | "pipeline";

interface OpenPull {
  /** The project or worktree folder of the pull request's repository. */
  rootId: string;
  number: number;
  tab: PullTab;
  /** The message to bring into view, by GitHub's id. */
  focus: string | null;
}

interface PullDialogState {
  /** The pull request the dialog shows, if it is open. */
  open: OpenPull | null;
  show: (rootId: string, number: number, tab?: PullTab, focus?: string) => void;
  setTab: (tab: PullTab) => void;
  close: () => void;
}

/** The pull request dialog. It opens from the overview's list and from a comment's chip in the chat. */
export const usePullDialog = create<PullDialogState>((set) => ({
  open: null,
  show: (rootId, number, tab = "description", focus) => set({ open: { rootId, number, tab, focus: focus ?? null } }),
  setTab: (tab) => set((s) => ({ open: s.open && { ...s.open, tab } })),
  close: () => set({ open: null }),
}));
