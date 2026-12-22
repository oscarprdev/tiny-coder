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
  /**
   * Reads them from GitHub. Without `force`, a recent answer for the same branch is kept.
   * With it, a new request starts and an older one still running is ignored.
   */
  load: (rootId: string, branch: string, force?: boolean) => Promise<void>;
  /** Reads a folder's list again, after a change to one of them. */
  reload: (rootId: string) => Promise<void>;
}

const FRESH_MS = 60_000;
/** The latest request of each folder; only its answer is kept. */
const inFlight = new Map<string, { branch: string }>();

export const usePulls = create<PullsState>((set, get) => ({
  byRoot: {},
  load: async (rootId, branch, force = false) => {
    const known = get().byRoot[rootId];
    if (!force && known?.branch === branch && Date.now() - known.loadedAt < FRESH_MS) return;
    if (!force && inFlight.get(rootId)?.branch === branch) return;
    const request = { branch };
    inFlight.set(rootId, request);
    try {
      const items = await api.gitPullRequests(rootId, branch);
      if (inFlight.get(rootId) !== request) return;
      set((s) => ({ byRoot: { ...s.byRoot, [rootId]: { branch, items, loadedAt: Date.now() } } }));
    } catch {
      // Offline or unreadable: keep what the list showed.
    } finally {
      if (inFlight.get(rootId) === request) inFlight.delete(rootId);
    }
  },
  reload: async (rootId) => {
    const branch = get().byRoot[rootId]?.branch;
    if (branch) await get().load(rootId, branch, true);
  },
}));
