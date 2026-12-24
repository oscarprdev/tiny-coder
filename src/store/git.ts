import { create } from "zustand";
import * as api from "../lib/commands";
import { FORGES } from "../lib/forge";
import { sameJson } from "../lib/equal";
import type { GitAction } from "../lib/gitActions";
import { toAppError, type AppError } from "../lib/ipc";
import { omit } from "../lib/omit";
import { readQueue } from "../lib/readQueue";
import type { FileDiff, GitOperation, GitOverview, NewPullRequest } from "../lib/types";
import { reportError, useToasts } from "./toasts";
import { activeRootId, placeLabel } from "./workspace";

export interface GitProjectState {
  overview: GitOverview | null;
  files: FileDiff[];
  /** Uncommitted files only: what the chat's changes card lists and Commit saves. */
  working: FileDiff[];
  additions: number;
  deletions: number;
  /** A merge or rebase left halfway through. */
  operation: GitOperation | null;
  /** The default branch, when the branch's commits conflict with it. */
  conflictsWith: string | null;
  /** The pushed branch was rewritten, so only a forced push goes. */
  rewritten: boolean;
  /** Commits of origin's copy of the branch that are not pulled, as last fetched. */
  behind: number;
  loading: boolean;
  error: AppError | null;
  /** When it was last read on request; a watched change leaves it. */
  loadedAt: number;
}

interface GitState {
  byProject: Record<string, GitProjectState>;
  /** The git island's action still under way in each folder, which all its threads show. */
  running: Record<string, GitAction>;
  setRunning: (rootId: string, action: GitAction | null) => void;
  /** Reads the branch and every change. */
  refresh: (projectId: string) => Promise<void>;
  /**
   * The same when the watcher saw the folder change: quietly, so a failure keeps what shows, and
   * once more afterwards when one is already running.
   */
  refreshChanged: (projectId: string) => void;
  /** Reads again after something was done to the folder: a read already running does not count. */
  reread: (projectId: string) => Promise<void>;
  /** Reads only the branch and its state: enough for a sidebar row, and it opens no files. */
  refreshOverview: (projectId: string) => Promise<void>;
  switchBranch: (projectId: string, branch: string) => Promise<boolean>;
  createBranch: (projectId: string, name: string) => Promise<boolean>;
  /** `needsForce` means git refused an unmerged branch; ask, then call again with `force`. */
  deleteBranch: (projectId: string, branch: string, force: boolean) => Promise<"deleted" | "needsForce" | "failed">;
  discardFile: (projectId: string, path: string) => Promise<void>;
  /** Lets go of a folder's diffs once it is no longer the open one. Its branch and totals stay. */
  release: (projectId: string) => void;
  /** Drops removed folders. A read of one that is still running is ignored. */
  forget: (rootIds: string[]) => void;
  /** These act on a checkout, all but `syncDefault` on its checked-out `branch`. They report their own errors and a success toast. */
  commit: (rootId: string, branch: string, message: string) => Promise<boolean>;
  pull: (rootId: string, branch: string) => Promise<boolean>;
  push: (rootId: string, branch: string) => Promise<boolean>;
  /** For a branch rewritten since it was pushed. */
  forcePush: (rootId: string, branch: string) => Promise<boolean>;
  /** Checks out the default `branch`, up to date with origin. */
  syncDefault: (rootId: string, branch: string) => Promise<boolean>;
  rebase: (rootId: string, branch: string, onto: string) => Promise<boolean>;
  createPullRequest: (rootId: string, branch: string, pull: NewPullRequest) => Promise<boolean>;
}

const empty: GitProjectState = {
  overview: null,
  files: [],
  working: [],
  additions: 0,
  deletions: 0,
  operation: null,
  conflictsWith: null,
  rewritten: false,
  behind: 0,
  loading: false,
  error: null,
  loadedAt: 0,
};

/** Removed folders. Their ids are never used again. */
const removed = new Set<string>();

/** `next`, with the objects of `prev` wherever nothing changed, so what shows them stays still. */
function reuseFiles(prev: FileDiff[], next: FileDiff[]): FileDiff[] {
  const known = new Map(prev.map((f) => [f.path, f]));
  const files = next.map((file) => {
    const old = known.get(file.path);
    return old && sameJson(old, file) ? old : file;
  });
  return files.length === prev.length && files.every((f, i) => f === prev[i]) ? prev : files;
}

export const useGit = create<GitState>((set, get) => {
  const patch = (projectId: string, next: Partial<GitProjectState>) => {
    if (removed.has(projectId)) return;
    set((s) => ({
      byProject: { ...s.byProject, [projectId]: { ...(s.byProject[projectId] ?? empty), ...next } },
    }));
  };

  const read = async (projectId: string, isLoud: () => boolean) => {
    try {
      const next = await api.gitSnapshot(projectId);
      const known = get().byProject[projectId] ?? empty;
      const files = reuseFiles(known.files, [...(next.branch ?? next.working), ...next.untracked]);
      // Without commits of its own the branch's list is the uncommitted one.
      const working = next.branch ? reuseFiles(known.working, [...next.working, ...next.untracked]) : files;
      const overview = sameJson(known.overview, next.overview) ? known.overview : next.overview;
      const { operation, conflictsWith, rewritten, behind } = next;
      // A folder that is not open keeps no diffs, also when its read ends after the user left it.
      const open = projectId === activeRootId();
      const loud = isLoud();
      // A watched change that git sees no difference in renders nothing.
      const same =
        overview === known.overview &&
        files === known.files &&
        working === known.working &&
        operation === known.operation &&
        conflictsWith === known.conflictsWith &&
        rewritten === known.rewritten &&
        behind === known.behind;
      if (!loud && open && same && known.loadedAt && !known.loading && !known.error) return;
      patch(projectId, {
        overview,
        files: open ? files : [],
        working: open ? working : [],
        additions: files.reduce((n, f) => n + f.additions, 0),
        deletions: files.reduce((n, f) => n + f.deletions, 0),
        operation,
        conflictsWith,
        rewritten,
        behind,
        error: null,
        loading: false,
        loadedAt: !open ? 0 : loud ? Date.now() : known.loadedAt || Date.now(),
      });
    } catch (e) {
      // A watched read can catch the repository halfway through a change, which tells of itself.
      if (!isLoud() && get().byProject[projectId]?.overview) return;
      patch(projectId, { ...empty, error: toAppError(e), loadedAt: Date.now() });
    }
  };

  const queue = readQueue(read, (projectId) => !removed.has(projectId) && projectId === activeRootId());

  /** Reads again after an action. A read already running may have started before it, so it does not count. */
  const reread = async (projectId: string) => {
    await queue.running(projectId);
    await get().refresh(projectId);
  };

  /** Runs a git action, toasts the outcome and re-reads the checkout, which may have changed even on failure. */
  const act = async (rootId: string, branch: string, work: () => Promise<unknown>, done: string, failed: string) => {
    const where = placeLabel(rootId, branch);
    try {
      const note = await work();
      useToasts.getState().show(done, where);
      // What it could not do, though it went through.
      if (typeof note === "string") useToasts.getState().show(note, where);
      return true;
    } catch (e) {
      reportError(e, `${failed} · ${where}`);
      return false;
    } finally {
      await reread(rootId);
    }
  };

  const forgeOf = (rootId: string) => FORGES[get().byProject[rootId]?.overview?.forge ?? "github"];

  return {
    byProject: {},
    reread,

    running: {},
    setRunning: (rootId, action) =>
      set((s) => ({ running: action ? { ...s.running, [rootId]: action } : omit(s.running, [rootId]) })),

    release: (projectId) => {
      if (get().byProject[projectId]) patch(projectId, { files: [], working: [], loadedAt: 0 });
    },

    forget: (rootIds) => {
      for (const id of rootIds) {
        removed.add(id);
        queue.drop(id);
        window.clearTimeout(scheduled.get(id));
        scheduled.delete(id);
      }
      set((s) => ({ byProject: omit(s.byProject, rootIds), running: omit(s.running, rootIds) }));
    },

    refresh: (projectId) => {
      if (!get().byProject[projectId]?.loading) patch(projectId, { loading: true });
      // Coalesces overlapping refreshes for the same project.
      return queue.request(projectId);
    },

    refreshChanged: (projectId) => {
      if (!removed.has(projectId)) queue.changed(projectId);
    },

    refreshOverview: async (projectId) => {
      // A full read is on its way and brings this too.
      const running = queue.running(projectId);
      if (running) return running;
      try {
        const overview = await api.gitOverview(projectId);
        if (!sameJson(get().byProject[projectId]?.overview, overview)) patch(projectId, { overview, error: null });
      } catch (e) {
        patch(projectId, { ...empty, error: toAppError(e) });
      }
    },

    switchBranch: async (projectId, branch) => {
      try {
        await api.gitSwitchBranch(projectId, branch);
        useToasts.getState().show("Switched branch", placeLabel(projectId, branch));
        await reread(projectId);
        return true;
      } catch (e) {
        reportError(e, `Switch failed · ${placeLabel(projectId, branch)}`);
        return false;
      }
    },

    createBranch: async (projectId, name) => {
      try {
        await api.gitCreateBranch(projectId, name);
        useToasts.getState().show("Created branch", placeLabel(projectId, name));
        await reread(projectId);
        return true;
      } catch (e) {
        reportError(e, `Create failed · ${placeLabel(projectId, name)}`);
        return false;
      }
    },

    deleteBranch: async (projectId, branch, force) => {
      try {
        await api.deleteBranch(projectId, branch, force);
        useToasts.getState().show("Deleted branch", placeLabel(projectId, branch));
        await reread(projectId);
        return "deleted";
      } catch (e) {
        if (toAppError(e).kind === "needsForce") return "needsForce";
        reportError(e, `Delete failed · ${placeLabel(projectId, branch)}`);
        return "failed";
      }
    },

    commit: (rootId, branch, message) =>
      act(rootId, branch, () => api.gitCommit(rootId, branch, message), "Committed", "Commit failed"),
    pull: (rootId, branch) => act(rootId, branch, () => api.gitPull(rootId, branch), "Pulled", "Pull failed"),
    push: (rootId, branch) => act(rootId, branch, () => api.gitPush(rootId, branch), "Pushed", "Push failed"),
    forcePush: (rootId, branch) =>
      act(rootId, branch, () => api.gitForcePush(rootId, branch), "Force pushed", "Push failed"),
    syncDefault: (rootId, branch) =>
      act(rootId, branch, () => api.gitSyncDefault(rootId), "Synced with origin", "Sync failed"),
    rebase: (rootId, branch, onto) =>
      act(rootId, branch, () => api.gitRebase(rootId, branch, onto), `Rebased onto ${onto}`, "Rebase failed"),
    createPullRequest: (rootId, branch, pull) =>
      act(
        rootId,
        branch,
        () => api.gitCreatePullRequest(rootId, branch, pull),
        forgeOf(rootId).created,
        forgeOf(rootId).createFailed,
      ),

    discardFile: async (projectId, path) => {
      try {
        await api.gitDiscardFile(projectId, path);
        useToasts.getState().show("Discarded changes", placeLabel(projectId, path));
      } catch (e) {
        reportError(e, `Discard failed · ${placeLabel(projectId, path)}`);
      }
      await reread(projectId);
    },
  };
});

/** True once git said this folder is not a repository. */
export const isNotRepo = (git: GitProjectState) => git.error?.kind === "notGitRepo";

export function useGitProject(projectId: string | null | undefined): GitProjectState {
  return useGit((s) => (projectId ? s.byProject[projectId] : undefined) ?? empty);
}

/** Refreshes git state shortly after something may have changed files (e.g. a terminal command). */
const scheduled = new Map<string, number>();
export function scheduleGitRefresh(projectId: string, delay = 1200) {
  window.clearTimeout(scheduled.get(projectId));
  scheduled.set(
    projectId,
    window.setTimeout(() => {
      scheduled.delete(projectId);
      void useGit.getState().refresh(projectId);
    }, delay),
  );
}
