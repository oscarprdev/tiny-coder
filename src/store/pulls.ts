import { create } from "zustand";
import * as api from "../lib/commands";
import { omit } from "../lib/omit";
import type { PullRequest } from "../lib/types";
import { useGit } from "./git";

interface FolderPulls {
  branch: string;
  /** The folder's commit when they were asked for: an answer about an older one can be told apart. */
  head: string | null;
  items: PullRequest[];
  loadedAt: number;
}

/** The review conversations of a pull request the agent was sent. */
interface Addressed {
  number: number;
  ids: string[];
  /** How many of them may still be unresolved: what is over that is new. */
  count: number;
}

/** Whether a folder's branch was already merged, as it was at one commit. */
interface MergedCheck {
  branch: string;
  head: string | null;
  /** The pull request that merged it. */
  number: number | null;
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
  /** By folder, in memory. */
  addressed: Record<string, Addressed>;
  /** Records the conversations `sent` to the agent; `open` are those still unresolved. */
  markAddressed: (rootId: string, number: number, sent: string[], open: string[]) => void;
  /** By folder, for the sidebar's rows and the chat's "new thread" card. Read it with `useMergedPull`. */
  merged: Record<string, MergedCheck>;
  /**
   * Asks GitHub whether the folder's branch was merged. An answer for the same commit is kept:
   * for `MERGED_FRESH_MS`, and for good once merged. `force` asks anyway.
   */
  checkMerged: (rootId: string, force?: boolean) => Promise<void>;
  /** Checks again every folder checked so far, when the window comes back. */
  recheckMerged: () => void;
  /** Drops removed folders. A request of one that is still running is ignored. */
  forget: (rootIds: string[]) => void;
}

const FRESH_MS = 60_000;
const MERGED_FRESH_MS = 5 * 60_000;
/** The latest request of each folder; only its answer is kept. */
const inFlight = new Map<string, { branch: string }>();
const checking = new Map<string, { branch: string; head: string | null }>();

export const usePulls = create<PullsState>((set, get) => ({
  byRoot: {},
  load: async (rootId, branch, force = false) => {
    const known = get().byRoot[rootId];
    if (!force && known?.branch === branch && Date.now() - known.loadedAt < FRESH_MS) return;
    if (!force && inFlight.get(rootId)?.branch === branch) return;
    const request = { branch };
    inFlight.set(rootId, request);
    const head = useGit.getState().byProject[rootId]?.overview?.headShort ?? null;
    try {
      const items = await api.gitPullRequests(rootId, branch);
      if (inFlight.get(rootId) !== request) return;
      set((s) => {
        const byRoot = { ...s.byRoot, [rootId]: { branch, head, items, loadedAt: Date.now() } };
        const sent = s.addressed[rootId];
        const open = sent && items.find((pr) => pr.number === sent.number)?.messages?.unresolved;
        // Some were resolved: what is written after that counts as new.
        if (!sent || open === undefined || open >= sent.count) return { byRoot };
        return { byRoot, addressed: { ...s.addressed, [rootId]: { ...sent, count: open } } };
      });
      // Merged here or on GitHub: the sidebar and the chat show it too.
      if (items.some((pr) => pr.state === "merged")) void get().checkMerged(rootId, true);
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

  addressed: {},
  markAddressed: (rootId, number, sent, open) =>
    set((s) => {
      const known = s.addressed[rootId];
      const ids = [...new Set([...(known?.number === number ? known.ids : []), ...sent])];
      const count = ids.filter((id) => open.includes(id)).length;
      return { addressed: { ...s.addressed, [rootId]: { number, ids, count } } };
    }),

  merged: {},
  checkMerged: async (rootId, force = false) => {
    const overview = useGit.getState().byProject[rootId]?.overview;
    if (!overview?.branch || overview.branch === overview.defaultBranch) return;
    const { branch, headShort: head } = overview;
    const isThis = (check: { branch: string; head: string | null }) => check.branch === branch && check.head === head;
    const known = get().merged[rootId];
    if (!force) {
      const running = checking.get(rootId);
      if (running && isThis(running)) return;
      if (known && isThis(known) && (known.number !== null || Date.now() - known.loadedAt < MERGED_FRESH_MS)) return;
    }
    const request = { branch, head };
    checking.set(rootId, request);
    try {
      const number = await api.gitMergedPull(rootId, branch);
      if (checking.get(rootId) !== request) return;
      set((s) => ({ merged: { ...s.merged, [rootId]: { branch, head, number, loadedAt: Date.now() } } }));
    } catch {
      // Offline or unreadable: keep what it showed.
    } finally {
      if (checking.get(rootId) === request) checking.delete(rootId);
    }
  },
  recheckMerged: () => {
    for (const rootId of Object.keys(get().merged)) void get().checkMerged(rootId);
  },
  forget: (rootIds) => {
    for (const id of rootIds) {
      inFlight.delete(id);
      checking.delete(id);
    }
    set((s) => ({
      byRoot: omit(s.byRoot, rootIds),
      addressed: omit(s.addressed, rootIds),
      merged: omit(s.merged, rootIds),
    }));
  },
}));

/** The pull request that merged the branch a folder has checked out; null while there is work left in it. */
export function useMergedPull(rootId: string): number | null {
  const branch = useGit((s) => s.byProject[rootId]?.overview?.branch);
  const head = useGit((s) => s.byProject[rootId]?.overview?.headShort);
  const check = usePulls((s) => s.merged[rootId]);
  return check && check.branch === branch && check.head === head ? check.number : null;
}
