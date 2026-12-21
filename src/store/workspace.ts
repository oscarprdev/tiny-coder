import { create } from "zustand";
import * as api from "../lib/commands";
import { toAppError } from "../lib/ipc";
import type { Message, Project, Root, ThreadStatus, ThreadSummary, Worktree } from "../lib/types";
import { useGit } from "./git";
import { reportError, useToasts } from "./toasts";
import { useUi } from "./ui";

/** Where a new thread goes. `branch` joins an existing branch; without it the thread gets a fresh one. */
export interface ThreadTarget {
  projectId: string;
  worktreeId?: string | null;
  branch?: string;
}

interface WorkspaceState {
  loaded: boolean;
  projects: Project[];
  worktrees: Worktree[];
  threads: ThreadSummary[];
  activeProjectId: string | null;
  /** Null while the project folder itself is active. */
  activeWorktreeId: string | null;
  activeThreadId: string | null;
  /** A branch picked with no thread open on it. Cleared by every other selection. */
  activeBranch: string | null;
  /** Open sidebar groups: projects (closed by default), worktrees and branches (open by default). */
  expanded: Record<string, boolean>;
  messages: Record<string, Message[]>;
  sending: Record<string, boolean>;
  /** The reply being written, per thread with a turn running. Saved as a message when the turn ends. */
  drafts: Record<string, string>;

  load: () => Promise<void>;
  openProject: () => Promise<void>;
  removeProject: (projectId: string) => Promise<void>;
  selectProject: (projectId: string) => void;
  toggleProject: (projectId: string) => void;
  toggleGroup: (key: string) => void;
  selectWorktree: (worktreeId: string) => void;
  createWorktree: (projectId: string, name: string) => Promise<Worktree | null>;
  removeWorktree: (worktreeId: string, force: boolean) => Promise<"removed" | "needsForce" | "failed">;
  renameBranch: (projectId: string, from: string, to: string) => Promise<boolean>;
  deleteBranch: (projectId: string, branch: string, force: boolean) => Promise<"removed" | "needsForce" | "failed">;
  createThread: (target?: ThreadTarget) => Promise<ThreadSummary | null>;
  /** Opens a thread. Unless `align` is false, the folder's checkout moves to the thread's branch. */
  selectThread: (threadId: string, align?: boolean) => Promise<void>;
  /** Selects a branch of a folder (project or worktree): its latest thread opens, or a new thread starts on it. */
  selectBranch: (rootId: string, branch: string) => Promise<void>;
  renameThread: (threadId: string, title: string) => Promise<void>;
  setThreadStatus: (threadId: string, status: ThreadStatus) => Promise<void>;
  deleteThread: (threadId: string) => Promise<void>;
  setThreadModel: (threadId: string, model: string) => Promise<void>;
  sendMessage: (text: string) => Promise<boolean>;
}

const LAST_SELECTION_KEY = "tiny-coder:selection";

function rememberSelection(projectId: string | null, worktreeId: string | null, threadId: string | null) {
  localStorage.setItem(LAST_SELECTION_KEY, JSON.stringify({ projectId, worktreeId, threadId }));
}

function upsertThread(threads: ThreadSummary[], thread: ThreadSummary) {
  const exists = threads.some((t) => t.id === thread.id);
  return exists ? threads.map((t) => (t.id === thread.id ? thread : t)) : [...threads, thread];
}

/** One checkout move at a time per folder, so quick switching cannot race two `git switch`es. */
const checkouts = new Map<string, Promise<void>>();

/**
 * Moves a folder's checkout to `branch` unless it is there already. Does nothing without a
 * repository or when the branch is gone (the chat banner explains that), or once `wanted` is
 * false because the user selected something else meanwhile. Git errors are toasted.
 */
function alignCheckout(rootId: string, branch: string, wanted: () => boolean): Promise<void> {
  const run = async () => {
    if (!wanted()) return;
    await useGit.getState().refresh(rootId);
    const overview = useGit.getState().byProject[rootId]?.overview;
    if (!overview || overview.branch === branch || !overview.branches.includes(branch) || !wanted()) return;
    await useGit.getState().switchBranch(rootId, branch);
  };
  const next = (checkouts.get(rootId) ?? Promise.resolve()).then(run).catch(() => {});
  checkouts.set(rootId, next);
  return next;
}

/** Whether `branch` of folder `rootId` is the one the sidebar is on: its thread is open, or it was picked bare. */
export function isBranchActive(s: WorkspaceState, rootId: string, branch: string) {
  if ((s.activeWorktreeId ?? s.activeProjectId) !== rootId) return false;
  const thread = s.threads.find((t) => t.id === s.activeThreadId);
  return thread ? thread.branch === branch : s.activeBranch === branch;
}

/** The turn of a thread is over: it is no longer sending and its draft is gone. */
function turnEnded(s: WorkspaceState, threadId: string) {
  const { [threadId]: _draft, ...drafts } = s.drafts;
  return { sending: { ...s.sending, [threadId]: false }, drafts };
}

/** Key of a branch group in `expanded`. */
export const branchKey = (rootId: string, branch: string) => `${rootId}:${branch}`;

/** State without the given threads and their messages; clears the selection if it was one of them. */
function withoutThreads(s: WorkspaceState, gone: Set<string>) {
  return {
    threads: s.threads.filter((t) => !gone.has(t.id)),
    messages: Object.fromEntries(Object.entries(s.messages).filter(([id]) => !gone.has(id))),
    activeThreadId: s.activeThreadId && gone.has(s.activeThreadId) ? null : s.activeThreadId,
  };
}

/** Re-reads git for a project's folder and its worktrees, which share their branches. */
function refreshProjectGit(projectId: string) {
  const { worktrees } = useWorkspace.getState();
  const ids = [projectId, ...worktrees.filter((w) => w.projectId === projectId).map((w) => w.id)];
  for (const id of ids) void useGit.getState().refresh(id);
}

/** Creating a thread can wait on a git fetch; a second click must not start another branch. */
let creatingThread = false;

/** Tells the user right after adding a folder that git features need a repository. */
async function warnIfNotRepo(rootId: string) {
  await useGit.getState().refresh(rootId);
  if (useGit.getState().byProject[rootId]?.error?.kind === "notGitRepo") {
    useToasts.getState().show("Not a git repository. Branches, worktrees and changes need one.");
  }
}

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  loaded: false,
  projects: [],
  worktrees: [],
  threads: [],
  activeProjectId: null,
  activeWorktreeId: null,
  activeThreadId: null,
  activeBranch: null,
  expanded: {},
  messages: {},
  sending: {},
  drafts: {},

  load: async () => {
    try {
      const workspace = await api.getWorkspace();
      let projectId: string | null = null;
      let worktreeId: string | null = null;
      let threadId: string | null = null;
      try {
        const saved = JSON.parse(localStorage.getItem(LAST_SELECTION_KEY) ?? "{}");
        if (workspace.projects.some((p) => p.id === saved.projectId)) projectId = saved.projectId;
        if (workspace.worktrees.some((w) => w.id === saved.worktreeId && w.projectId === projectId)) {
          worktreeId = saved.worktreeId;
        }
        if (workspace.threads.some((t) => t.id === saved.threadId)) threadId = saved.threadId;
      } catch {
        // ignore a corrupt saved selection
      }
      projectId ??= workspace.projects[0]?.id ?? null;
      set({
        loaded: true,
        projects: workspace.projects,
        worktrees: workspace.worktrees,
        threads: workspace.threads,
        activeProjectId: projectId,
        activeWorktreeId: worktreeId,
        expanded: projectId ? { [projectId]: true } : {},
      });
      // Restoring the last session never moves a checkout.
      if (threadId) await get().selectThread(threadId, false);
    } catch (e) {
      set({ loaded: true });
      reportError(e);
    }
  },

  openProject: async () => {
    try {
      const project = await api.openProject();
      if (!project) return;
      const isNew = !get().projects.some((p) => p.id === project.id);
      set((s) => ({
        projects: isNew ? [...s.projects, project] : s.projects,
        activeProjectId: project.id,
        activeWorktreeId: null,
        activeThreadId: null,
        activeBranch: null,
        expanded: { ...s.expanded, [project.id]: true },
      }));
      rememberSelection(project.id, null, null);
      if (isNew) void warnIfNotRepo(project.id);
    } catch (e) {
      reportError(e);
    }
  },

  removeProject: async (projectId) => {
    try {
      await api.removeProject(projectId);
      set((s) => {
        const projects = s.projects.filter((p) => p.id !== projectId);
        const removedActive = s.activeProjectId === projectId;
        return {
          projects,
          worktrees: s.worktrees.filter((w) => w.projectId !== projectId),
          threads: s.threads.filter((t) => t.projectId !== projectId),
          activeProjectId: removedActive ? (projects[0]?.id ?? null) : s.activeProjectId,
          activeWorktreeId: removedActive ? null : s.activeWorktreeId,
          activeThreadId: removedActive ? null : s.activeThreadId,
          activeBranch: removedActive ? null : s.activeBranch,
        };
      });
    } catch (e) {
      reportError(e);
    }
  },

  selectProject: (projectId) => {
    set((s) => {
      const thread = s.threads.find((t) => t.id === s.activeThreadId);
      const keep = thread?.projectId === projectId && thread.worktreeId === null;
      return {
        activeProjectId: projectId,
        activeWorktreeId: null,
        activeThreadId: keep ? s.activeThreadId : null,
        activeBranch: null,
      };
    });
    rememberSelection(projectId, null, get().activeThreadId);
  },

  toggleProject: (projectId) => {
    set((s) => ({ expanded: { ...s.expanded, [projectId]: !s.expanded[projectId] } }));
  },

  toggleGroup: (key) => {
    set((s) => ({ expanded: { ...s.expanded, [key]: !(s.expanded[key] ?? true) } }));
  },

  selectWorktree: (worktreeId) => {
    const worktree = get().worktrees.find((w) => w.id === worktreeId);
    if (!worktree) return;
    set((s) => {
      const thread = s.threads.find((t) => t.id === s.activeThreadId);
      const keep = thread?.worktreeId === worktreeId;
      return {
        activeProjectId: worktree.projectId,
        activeWorktreeId: worktreeId,
        activeThreadId: keep ? s.activeThreadId : null,
        activeBranch: null,
      };
    });
    rememberSelection(worktree.projectId, worktreeId, get().activeThreadId);
  },

  createWorktree: async (projectId, name) => {
    try {
      const worktree = await api.createWorktree(projectId, name);
      set((s) => ({
        worktrees: [...s.worktrees, worktree],
        activeProjectId: projectId,
        activeWorktreeId: worktree.id,
        activeThreadId: null,
        activeBranch: null,
        expanded: { ...s.expanded, [projectId]: true, [worktree.id]: true },
      }));
      rememberSelection(projectId, worktree.id, null);
      void useGit.getState().refresh(worktree.id);
      return worktree;
    } catch (e) {
      reportError(e);
      return null;
    }
  },

  removeWorktree: async (worktreeId, force) => {
    try {
      await api.removeWorktree(worktreeId, force);
    } catch (e) {
      if (toAppError(e).kind === "needsForce") return "needsForce";
      reportError(e);
      return "failed";
    }
    const ui = useUi.getState();
    for (const tab of ui.terminals.filter((t) => t.projectId === worktreeId)) ui.closeTerminal(tab.key);
    set((s) => {
      const gone = new Set(s.threads.filter((t) => t.worktreeId === worktreeId).map((t) => t.id));
      return {
        ...withoutThreads(s, gone),
        worktrees: s.worktrees.filter((w) => w.id !== worktreeId),
        activeWorktreeId: s.activeWorktreeId === worktreeId ? null : s.activeWorktreeId,
      };
    });
    const { activeProjectId, activeWorktreeId, activeThreadId } = get();
    rememberSelection(activeProjectId, activeWorktreeId, activeThreadId);
    return "removed";
  },

  renameBranch: async (projectId, from, to) => {
    try {
      const name = await api.renameBranch(projectId, from, to);
      set((s) => ({
        threads: s.threads.map((t) => (t.projectId === projectId && t.branch === from ? { ...t, branch: name } : t)),
        activeBranch: s.activeProjectId === projectId && s.activeBranch === from ? name : s.activeBranch,
      }));
      useToasts.getState().show(`Renamed to ${name}`);
      refreshProjectGit(projectId);
      return true;
    } catch (e) {
      reportError(e);
      return false;
    }
  },

  deleteBranch: async (projectId, branch, force) => {
    try {
      await api.deleteBranch(projectId, branch, force);
    } catch (e) {
      if (toAppError(e).kind === "needsForce") return "needsForce";
      reportError(e);
      return "failed";
    }
    set((s) => {
      const gone = new Set(s.threads.filter((t) => t.projectId === projectId && t.branch === branch).map((t) => t.id));
      return {
        ...withoutThreads(s, gone),
        activeBranch: s.activeProjectId === projectId && s.activeBranch === branch ? null : s.activeBranch,
      };
    });
    const { activeProjectId, activeWorktreeId, activeThreadId } = get();
    rememberSelection(activeProjectId, activeWorktreeId, activeThreadId);
    useToasts.getState().show(`Deleted ${branch}`);
    refreshProjectGit(projectId);
    return "removed";
  },

  createThread: async (target) => {
    const state = get();
    const projectId = target?.projectId ?? state.activeProjectId;
    if (!projectId) return null;
    const worktreeId = target ? (target.worktreeId ?? null) : state.activeWorktreeId;
    const rootId = worktreeId ?? projectId;
    // Without a target, a thread joins the branch picked in the sidebar, else it gets a fresh one.
    const branch = target ? target.branch : state.activeThreadId === null ? (state.activeBranch ?? undefined) : undefined;
    if (creatingThread) return null;
    creatingThread = true;
    try {
      const thread = await api.createThread(projectId, worktreeId, branch ?? null);
      // A fresh branch moves HEAD; read it before the chat compares branches.
      if (!branch) await useGit.getState().refresh(rootId);
      set((s) => ({
        threads: [...s.threads, thread],
        messages: { ...s.messages, [thread.id]: [] },
        activeProjectId: projectId,
        activeWorktreeId: worktreeId,
        activeThreadId: thread.id,
        activeBranch: null,
        expanded: {
          ...s.expanded,
          [projectId]: true,
          [rootId]: true,
          ...(thread.branch ? { [branchKey(rootId, thread.branch)]: true } : {}),
        },
      }));
      rememberSelection(projectId, worktreeId, thread.id);
      return thread;
    } catch (e) {
      reportError(e);
      return null;
    } finally {
      creatingThread = false;
    }
  },

  selectThread: async (threadId, align = true) => {
    const thread = get().threads.find((t) => t.id === threadId);
    if (!thread) return;
    set({
      activeThreadId: threadId,
      activeProjectId: thread.projectId,
      activeWorktreeId: thread.worktreeId,
      activeBranch: null,
    });
    rememberSelection(thread.projectId, thread.worktreeId, threadId);
    if (align && thread.branch) {
      void alignCheckout(thread.worktreeId ?? thread.projectId, thread.branch, () => get().activeThreadId === threadId);
    }
    if (get().messages[threadId]) return;
    try {
      const messages = await api.getThreadMessages(threadId);
      set((s) => ({ messages: { ...s.messages, [threadId]: messages } }));
    } catch (e) {
      reportError(e);
    }
  },

  selectBranch: async (rootId, branch) => {
    const worktree = get().worktrees.find((w) => w.id === rootId) ?? null;
    const projectId = worktree?.projectId ?? rootId;
    const worktreeId = worktree?.id ?? null;
    const latest = get()
      .threads.filter((t) => t.projectId === projectId && t.worktreeId === worktreeId && t.branch === branch)
      .filter((t) => t.status === "active")
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (latest) return get().selectThread(latest.id);
    set((s) => ({
      activeProjectId: projectId,
      activeWorktreeId: worktreeId,
      activeThreadId: null,
      activeBranch: branch,
      expanded: { ...s.expanded, [projectId]: true, [rootId]: true, [branchKey(rootId, branch)]: true },
    }));
    rememberSelection(projectId, worktreeId, null);
    const stillHere = () => get().activeThreadId === null && get().activeBranch === branch;
    await alignCheckout(rootId, branch, stillHere);
    // No thread on this branch yet: start one, so picking a branch always lands in a chat.
    if (stillHere()) await get().createThread({ projectId, worktreeId, branch });
  },

  renameThread: async (threadId, title) => {
    try {
      const thread = await api.renameThread(threadId, title);
      set((s) => ({ threads: upsertThread(s.threads, thread) }));
    } catch (e) {
      reportError(e);
    }
  },

  setThreadStatus: async (threadId, status) => {
    try {
      const thread = await api.setThreadStatus(threadId, status);
      set((s) => ({ threads: upsertThread(s.threads, thread) }));
    } catch (e) {
      reportError(e);
    }
  },

  deleteThread: async (threadId) => {
    try {
      await api.deleteThread(threadId);
      set((s) => {
        const { [threadId]: _removed, ...messages } = s.messages;
        return {
          threads: s.threads.filter((t) => t.id !== threadId),
          messages,
          activeThreadId: s.activeThreadId === threadId ? null : s.activeThreadId,
        };
      });
    } catch (e) {
      reportError(e);
    }
  },

  setThreadModel: async (threadId, model) => {
    try {
      const thread = await api.setThreadModel(threadId, model);
      set((s) => ({ threads: upsertThread(s.threads, thread) }));
    } catch (e) {
      reportError(e);
    }
  },

  sendMessage: async (text) => {
    let threadId = get().activeThreadId;
    if (!threadId) {
      const created = await get().createThread();
      if (!created) return false;
      threadId = created.id;
    }
    const id = threadId;
    const model = get().threads.find((t) => t.id === id)?.model ?? useUi.getState().lastModel;
    // Show the message at once; the saved copy replaces it when the turn ends.
    const known = get().messages[id]?.length ?? 0;
    const pending: Message = { id: `pending-${Date.now()}`, role: "user", text: text.trim(), createdAt: Date.now() };
    set((s) => ({
      sending: { ...s.sending, [id]: true },
      drafts: { ...s.drafts, [id]: "" },
      messages: { ...s.messages, [id]: [...(s.messages[id] ?? []), pending] },
    }));
    try {
      const result = await api.sendMessage(id, text, model, (event) => {
        if (!get().sending[id]) return; // arrived after the turn ended
        set((s) => {
          const draft = s.drafts[id] ?? "";
          const next = event.kind === "reset" ? "" : draft ? draft + event.text : event.text.trimStart();
          return { drafts: { ...s.drafts, [id]: next } };
        });
      });
      useUi.getState().touchModel(model);
      set((s) => ({
        ...turnEnded(s, id),
        threads: upsertThread(s.threads, result.thread),
        messages: {
          ...s.messages,
          [id]: [...(s.messages[id] ?? []).filter((m) => m.id !== pending.id), ...result.messages],
        },
      }));
      return true;
    } catch (e) {
      reportError(e);
      // The message may have been saved before the failure: the saved thread is the truth.
      const saved = await api.getThreadMessages(id).catch(() => null);
      set((s) => ({
        ...turnEnded(s, id),
        messages: { ...s.messages, [id]: saved ?? (s.messages[id] ?? []).filter((m) => m.id !== pending.id) },
      }));
      // Saved: it stays in the chat, so the composer must not take the text back.
      return (saved?.length ?? 0) > known;
    }
  },
}));

export function useActiveProject() {
  return useWorkspace((s) => s.projects.find((p) => p.id === s.activeProjectId) ?? null);
}

export function useActiveWorktree() {
  return useWorkspace((s) => s.worktrees.find((w) => w.id === s.activeWorktreeId) ?? null);
}

/** The folder git, files and terminals act on: the active worktree, else the active project. */
export function useActiveRoot(): Root | null {
  const project = useActiveProject();
  const worktree = useActiveWorktree();
  return worktree ?? project;
}

export function useActiveThread() {
  return useWorkspace((s) => s.threads.find((t) => t.id === s.activeThreadId) ?? null);
}
