import { create } from "zustand";
import * as api from "../lib/commands";
import { toAppError } from "../lib/ipc";
import { once } from "../lib/once";
import { omit } from "../lib/omit";
import { hasProvider, providerOf, PROVIDERS } from "../lib/providers";
import type {
  AttachmentInfo,
  CodeSelection,
  CommentSelection,
  Message,
  Permission,
  Project,
  Root,
  ThreadSummary,
  Worktree,
} from "../lib/types";
import { useAi } from "./ai";
import { useGit } from "./git";
import { beginTurn, endTurn, pushTurnEvent } from "./live";
import { modelFor } from "./models";
import { reportError, useToasts } from "./toasts";
import { useOrder } from "./order";
import { forgetDrafts } from "./pullDrafts";
import { usePulls } from "./pulls";
import { useSkills } from "./skills";
import { useUi } from "./ui";

/** Where a new thread goes: a project folder, or one of its worktrees. */
export interface ThreadTarget {
  projectId: string;
  worktreeId?: string | null;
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
  /** Open sidebar groups: projects (closed by default), worktrees (open by default). */
  expanded: Record<string, boolean>;
  messages: Record<string, Message[]>;
  sending: Record<string, boolean>;
  /** A turn ended and the thread has not been opened or sent to since: the sidebar shows a tick. */
  finished: Record<string, boolean>;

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
  createThread: (target?: ThreadTarget) => Promise<ThreadSummary | null>;
  /** Opens a thread. Its folder keeps the branch it has checked out. */
  selectThread: (threadId: string) => Promise<void>;
  renameThread: (threadId: string, title: string) => Promise<void>;
  deleteThread: (threadId: string) => Promise<void>;
  setThreadModel: (threadId: string, model: string) => Promise<void>;
  setThreadEffort: (threadId: string, effort: string) => Promise<void>;
  setThreadPermission: (threadId: string, permission: Permission) => Promise<void>;
  /** Stops the thread's running turn. The reply so far stays in the chat. */
  stopTurn: (threadId: string) => Promise<void>;
  sendMessage: (
    text: string,
    attachments?: AttachmentInfo[],
    references?: CodeSelection[],
    comments?: CommentSelection[],
    /** Runs once the message is known to be saved, which may be long before the turn ends. */
    onSaved?: () => void,
  ) => Promise<boolean>;
  /** The `clean` command: stops the turn, then empties the thread and forgets its session. */
  cleanThread: (threadId: string) => Promise<void>;
  /** The `summarize` command: runs `/compact` in the thread's session. */
  summarizeThread: (threadId: string) => Promise<void>;
}

/** The turn running per thread, so a new message can wait for the one it stopped. */
const inflight = new Map<string, Promise<unknown>>();

/** Stops the turns running in these threads and waits until what they wrote is saved. */
async function settleTurns(threadIds: string[]) {
  const { sending, stopTurn } = useWorkspace.getState();
  await Promise.all(
    threadIds
      .filter((id) => sending[id])
      .map(async (id) => {
        await stopTurn(id);
        await inflight.get(id);
      }),
  );
}

const LAST_SELECTION_KEY = "tiny-coder:selection";

function rememberSelection(projectId: string | null, worktreeId: string | null, threadId: string | null) {
  localStorage.setItem(LAST_SELECTION_KEY, JSON.stringify({ projectId, worktreeId, threadId }));
}

function upsertThread(threads: ThreadSummary[], thread: ThreadSummary) {
  const exists = threads.some((t) => t.id === thread.id);
  return exists ? threads.map((t) => (t.id === thread.id ? thread : t)) : [...threads, thread];
}

/** Threads whose messages stay loaded, last opened first. Rust has them all, and opening one is quick. */
let recentThreads: string[] = [];
const KEEP_THREADS = 6;

/** The loaded messages without those of threads opened long ago. A thread with a turn running keeps its own. */
function trimMessages(s: WorkspaceState, opened: string) {
  recentThreads = [opened, ...recentThreads.filter((id) => id !== opened)].slice(0, KEEP_THREADS);
  return Object.fromEntries(Object.entries(s.messages).filter(([id]) => recentThreads.includes(id) || s.sending[id]));
}

/** State without the given threads and their messages; clears the selection if it was one of them. */
function withoutThreads(s: WorkspaceState, gone: Set<string>) {
  return {
    threads: s.threads.filter((t) => !gone.has(t.id)),
    messages: Object.fromEntries(Object.entries(s.messages).filter(([id]) => !gone.has(id))),
    activeThreadId: s.activeThreadId && gone.has(s.activeThreadId) ? null : s.activeThreadId,
  };
}

/** Re-reads git for a project's folder and its worktrees, which share their branches. Only the open one shows its changes. */
function refreshProjectGit(projectId: string) {
  const { worktrees, activeProjectId, activeWorktreeId } = useWorkspace.getState();
  const ids = [projectId, ...worktrees.filter((w) => w.projectId === projectId).map((w) => w.id)];
  const { refresh, refreshOverview } = useGit.getState();
  for (const id of ids) void (id === (activeWorktreeId ?? activeProjectId) ? refresh(id) : refreshOverview(id));
}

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
  expanded: {},
  messages: {},
  sending: {},
  finished: {},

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
      if (threadId) await get().selectThread(threadId);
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
      const rootIds = [projectId, ...get().worktrees.filter((w) => w.projectId === projectId).map((w) => w.id)];
      await settleTurns(get().threads.filter((t) => t.projectId === projectId).map((t) => t.id));
      await api.removeProject(projectId);
      set((s) => {
        const projects = s.projects.filter((p) => p.id !== projectId);
        const removedActive = s.activeProjectId === projectId;
        const gone = new Set(s.threads.filter((t) => t.projectId === projectId).map((t) => t.id));
        return {
          ...withoutThreads(s, gone),
          expanded: omit(s.expanded, rootIds),
          projects,
          worktrees: s.worktrees.filter((w) => w.projectId !== projectId),
          activeProjectId: removedActive ? (projects[0]?.id ?? null) : s.activeProjectId,
          activeWorktreeId: removedActive ? null : s.activeWorktreeId,
          activeThreadId: removedActive ? null : s.activeThreadId,
        };
      });
      // Same tick as the above, so the Terminal tab never opens a new shell for a folder on its way out.
      useUi.getState().forgetFolders(rootIds);
      useGit.getState().forget(rootIds);
      usePulls.getState().forget(rootIds);
      useSkills.getState().forget(rootIds);
      useOrder.getState().forget(projectId, rootIds);
      forgetDrafts(rootIds);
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
      // An agent still at work would write into the folder while it goes away.
      await settleTurns(get().threads.filter((t) => t.worktreeId === worktreeId).map((t) => t.id));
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
      useToasts.getState().show("Renamed branch", placeLabel(projectId, `${from} → ${name}`));
      refreshProjectGit(projectId);
      return true;
    } catch (e) {
      reportError(e);
      return false;
    }
  },

  createThread: async (target) => {
    const state = get();
    const projectId = target?.projectId ?? state.activeProjectId;
    if (!projectId) return null;
    const worktreeId = target ? (target.worktreeId ?? null) : state.activeWorktreeId;
    const rootId = worktreeId ?? projectId;
    try {
      const thread = await api.createThread(projectId, worktreeId);
      set((s) => ({
        threads: [...s.threads, thread],
        messages: { ...s.messages, [thread.id]: [] },
        activeProjectId: projectId,
        activeWorktreeId: worktreeId,
        activeThreadId: thread.id,
        expanded: { ...s.expanded, [projectId]: true, [rootId]: true },
      }));
      rememberSelection(projectId, worktreeId, thread.id);
      return thread;
    } catch (e) {
      reportError(e);
      return null;
    }
  },

  selectThread: async (threadId) => {
    const thread = get().threads.find((t) => t.id === threadId);
    if (!thread) return;
    set((s) => ({
      activeThreadId: threadId,
      activeProjectId: thread.projectId,
      activeWorktreeId: thread.worktreeId,
      finished: { ...s.finished, [threadId]: false },
      messages: trimMessages(s, threadId),
    }));
    rememberSelection(thread.projectId, thread.worktreeId, threadId);
    if (get().messages[threadId]) return;
    try {
      const saved = await api.getThreadMessages(threadId);
      set((s) => {
        // A message sent while this loaded is there already: what was saved before it goes above.
        const sent = s.messages[threadId] ?? [];
        const before = saved.filter((m) => !sent[0] || m.createdAt < sent[0].createdAt);
        return { messages: { ...s.messages, [threadId]: [...before, ...sent] } };
      });
    } catch (e) {
      reportError(e);
    }
  },

  renameThread: async (threadId, title) => {
    try {
      const thread = await api.renameThread(threadId, title);
      set((s) => ({ threads: upsertThread(s.threads, thread) }));
    } catch (e) {
      reportError(e);
    }
  },

  deleteThread: async (threadId) => {
    try {
      await settleTurns([threadId]);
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

  setThreadEffort: async (threadId, effort) => {
    try {
      const thread = await api.setThreadEffort(threadId, effort);
      set((s) => ({ threads: upsertThread(s.threads, thread) }));
    } catch (e) {
      reportError(e);
    }
  },

  setThreadPermission: async (threadId, permission) => {
    try {
      const thread = await api.setThreadPermission(threadId, permission);
      set((s) => ({ threads: upsertThread(s.threads, thread) }));
    } catch (e) {
      reportError(e);
    }
  },

  stopTurn: async (threadId) => {
    try {
      await api.stopTurn(threadId);
    } catch (e) {
      reportError(e);
    }
  },

  cleanThread: async (threadId) => {
    // The stopped turn saves its messages first; clearing before that would let them land after.
    await settleTurns([threadId]);
    try {
      const thread = await api.cleanThread(threadId);
      set((s) => ({
        threads: upsertThread(s.threads, thread),
        messages: { ...s.messages, [threadId]: [] },
        finished: { ...s.finished, [threadId]: false },
      }));
    } catch (e) {
      reportError(e);
    }
  },

  summarizeThread: async (threadId) => {
    const thread = get().threads.find((t) => t.id === threadId);
    const model = modelFor(thread);
    if (!PROVIDERS[providerOf(model)].commands) {
      useToasts.getState().show("Commands need Claude Code");
      return;
    }
    if (!thread?.turnModel) {
      useToasts.getState().show("Nothing to summarize yet");
      return;
    }
    // Rust refuses it too, but only once the running turn is stopped.
    if (!hasProvider(thread.turnModel) || providerOf(thread.turnModel) !== providerOf(model)) {
      useToasts.getState().show("Only a conversation with Claude Code can be summarized");
      return;
    }
    await settleTurns([threadId]);
    const effort = thread?.effort ?? useUi.getState().lastEffort;
    const permission = thread?.permission ?? useUi.getState().lastPermission;
    const pending: Message = {
      id: `pending-summary-${Date.now()}`,
      role: "summary",
      text: "Summarizing thread...",
      createdAt: Date.now(),
      references: [],
      attachments: [],
    };
    set((s) => ({
      sending: { ...s.sending, [threadId]: true },
      finished: { ...s.finished, [threadId]: false },
      messages: { ...s.messages, [threadId]: [...(s.messages[threadId] ?? []), pending] },
    }));
    let turnDone = () => {};
    const turn = new Promise<void>((resolve) => (turnDone = resolve));
    inflight.set(threadId, turn);
    try {
      // The compact output is not shown: the divider is the whole feedback.
      const summary = await api.summarizeThread(threadId, model, effort, permission, () => {});
      const saved = await api.getThreadMessages(threadId);
      set((s) => ({
        sending: { ...s.sending, [threadId]: false },
        finished: { ...s.finished, [threadId]: true },
        threads: upsertThread(s.threads, summary),
        messages: { ...s.messages, [threadId]: saved },
      }));
    } catch (e) {
      reportError(e);
      const saved = await api.getThreadMessages(threadId).catch(() => null);
      set((s) => ({
        sending: { ...s.sending, [threadId]: false },
        messages: { ...s.messages, [threadId]: saved ?? (s.messages[threadId] ?? []).filter((m) => m.id !== pending.id) },
      }));
    } finally {
      if (inflight.get(threadId) === turn) inflight.delete(threadId);
      turnDone();
    }
  },

  sendMessage: async (text, attachments = [], references = [], comments = [], onSaved = () => {}) => {
    // Rust saves the message before the agent runs: its first event says so.
    const markSaved = once(onSaved);
    let threadId = get().activeThreadId;
    if (!threadId) {
      const created = await get().createThread();
      if (!created) return false;
      threadId = created.id;
    }
    const id = threadId;
    // A turn still running is stopped first; its saved messages must land before this one.
    await settleTurns([id]);
    const thread = get().threads.find((t) => t.id === id);
    const model = modelFor(thread);
    const effort = thread?.effort ?? useUi.getState().lastEffort;
    const permission = thread?.permission ?? useUi.getState().lastPermission;
    // Show the message at once; the saved copy replaces it when the turn ends.
    const known = get().messages[id]?.length ?? 0;
    const pending: Message = {
      id: `pending-${Date.now()}`,
      role: "user",
      text: text.trim(),
      createdAt: Date.now(),
      references: references.map(({ path, startLine, endLine, removed }) => ({ path, startLine, endLine, removed })),
      comments: comments.map(({ number, commentId, author, forge, path, line }) => ({ number, commentId, author, forge, path, line })),
      attachments,
    };
    // A thread whose last turn ran with another model shows the divider at once, as Rust will save it.
    const lastModel = thread?.turnModel;
    const switched: Message | null =
      lastModel && lastModel !== model
        ? {
            id: `pending-model-${Date.now()}`,
            role: "model",
            text: useAi.getState().models.find((m) => m.id === model)?.name ?? model,
            model,
            createdAt: Date.now(),
            references: [],
            attachments: [],
          }
        : null;
    const isPending = (m: Message) => m.id === pending.id || m.id === switched?.id;
    set((s) => ({
      sending: { ...s.sending, [id]: true },
      finished: { ...s.finished, [id]: false },
      messages: { ...s.messages, [id]: [...(s.messages[id] ?? []), ...(switched ? [switched] : []), pending] },
    }));
    beginTurn(id);
    // Resolves once this turn's messages are in the store, for a message that stops it.
    let turnDone = () => {};
    const turn = new Promise<void>((resolve) => (turnDone = resolve));
    inflight.set(id, turn);
    try {
      const files = attachments.map((a) => a.id);
      const result = await api.sendMessage(id, text, model, effort, permission, files, references, comments, (event) => {
        markSaved();
        pushTurnEvent(id, event);
      });
      markSaved();
      useUi.getState().touchModel(model);
      set((s) => ({
        sending: { ...s.sending, [id]: false },
        finished: { ...s.finished, [id]: true },
        threads: upsertThread(s.threads, result.thread),
        messages: {
          ...s.messages,
          [id]: [...(s.messages[id] ?? []).filter((m) => !isPending(m)), ...result.messages],
        },
      }));
      return true;
    } catch (e) {
      reportError(e);
      // The message may have been saved before the failure: the saved thread is the truth.
      const saved = await api.getThreadMessages(id).catch(() => null);
      set((s) => ({
        sending: { ...s.sending, [id]: false },
        messages: { ...s.messages, [id]: saved ?? (s.messages[id] ?? []).filter((m) => !isPending(m)) },
      }));
      // Saved: it stays in the chat, so the composer must not take the text back.
      const kept = (saved?.length ?? 0) > known;
      if (kept) markSaved();
      return kept;
    } finally {
      endTurn(id);
      if (inflight.get(id) === turn) inflight.delete(id);
      turnDone();
    }
  },
}));

const rootOf = (s: WorkspaceState) => s.activeWorktreeId ?? s.activeProjectId;

/** The id of the folder on screen, outside React. */
export const activeRootId = () => rootOf(useWorkspace.getState());

// Diffs are large: only the folder on screen keeps them.
useWorkspace.subscribe((state, prev) => {
  const left = rootOf(prev);
  if (left && left !== rootOf(state)) useGit.getState().release(left);
});

export function useActiveProject() {
  return useWorkspace((s) => s.projects.find((p) => p.id === s.activeProjectId) ?? null);
}

export function useActiveWorktree() {
  return useWorkspace((s) => s.worktrees.find((w) => w.id === s.activeWorktreeId) ?? null);
}

/** The folder git, files and terminals act on: the active worktree, else the active project. */
/** "repo · what", so a toast says where something happened. A worktree's repo is its project. */
export function placeLabel(rootId: string, what: string | null): string {
  const { projects, worktrees } = useWorkspace.getState();
  const projectId = worktrees.find((w) => w.id === rootId)?.projectId ?? rootId;
  const repo = projects.find((p) => p.id === projectId)?.name;
  return [repo, what].filter(Boolean).join(" · ");
}

export function useActiveRoot(): Root | null {
  const project = useActiveProject();
  const worktree = useActiveWorktree();
  return worktree ?? project;
}

export function useActiveThread() {
  return useWorkspace((s) => s.threads.find((t) => t.id === s.activeThreadId) ?? null);
}
