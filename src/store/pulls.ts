import { create } from "zustand";
import * as api from "../lib/commands";
import type { PullRequest } from "../lib/types";

interface FolderPulls {
  branch: string;
  items: PullRequest[];
  loadedAt: number;
}

interface PullsState {
  /** The pull requests of the branch each folder (project or worktree) has checked out. */
  byRoot: Record<string, FolderPulls>;
  /** Reads them from GitHub. Without `force`, a recent answer for the same branch is kept. */
  load: (rootId: string, branch: string, force?: boolean) => Promise<void>;
}

const FRESH_MS = 60_000;
const inFlight = new Set<string>();

export const usePulls = create<PullsState>((set, get) => ({
  byRoot: {},
  load: async (rootId, branch, force = false) => {
    const known = get().byRoot[rootId];
    if (!force && known?.branch === branch && Date.now() - known.loadedAt < FRESH_MS) return;
    const key = `${rootId}\u0000${branch}`;
    if (inFlight.has(key)) return;
    inFlight.add(key);
    try {
      const items = await api.gitPullRequests(rootId, branch);
      set((s) => ({ byRoot: { ...s.byRoot, [rootId]: { branch, items, loadedAt: Date.now() } } }));
    } catch {
      // Offline or unreadable: keep what the list showed.
    } finally {
      inFlight.delete(key);
    }
  },
}));
