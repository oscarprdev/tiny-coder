import { create } from "zustand";
import * as api from "../lib/commands";
import type { Message, Project, ThreadStatus, ThreadSummary } from "../lib/types";
import { reportError } from "./toasts";

interface WorkspaceState {
  loaded: boolean;
  projects: Project[];
  threads: ThreadSummary[];
  agentName: string;
  activeProjectId: string | null;
  activeThreadId: string | null;
  /** Projects whose threads are listed in the sidebar. */
  expanded: Record<string, boolean>;
  messages: Record<string, Message[]>;
  sending: Record<string, boolean>;

  load: () => Promise<void>;
  openProject: () => Promise<void>;
  removeProject: (projectId: string) => Promise<void>;
  selectProject: (projectId: string) => void;
  toggleProject: (projectId: string) => void;
  createThread: (projectId?: string) => Promise<ThreadSummary | null>;
  selectThread: (threadId: string) => Promise<void>;
  renameThread: (threadId: string, title: string) => Promise<void>;
  setThreadStatus: (threadId: string, status: ThreadStatus) => Promise<void>;
  deleteThread: (threadId: string) => Promise<void>;
  sendMessage: (text: string) => Promise<boolean>;
}

const LAST_SELECTION_KEY = "tiny-coder:selection";

function rememberSelection(projectId: string | null, threadId: string | null) {
  localStorage.setItem(LAST_SELECTION_KEY, JSON.stringify({ projectId, threadId }));
}

function upsertThread(threads: ThreadSummary[], thread: ThreadSummary) {
  const exists = threads.some((t) => t.id === thread.id);
  return exists ? threads.map((t) => (t.id === thread.id ? thread : t)) : [...threads, thread];
}

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  loaded: false,
  projects: [],
  threads: [],
  agentName: "Claude Code",
  activeProjectId: null,
  activeThreadId: null,
  expanded: {},
  messages: {},
  sending: {},

  load: async () => {
    try {
      const [workspace, agent] = await Promise.all([api.getWorkspace(), api.getAgentInfo()]);
      let projectId: string | null = null;
      let threadId: string | null = null;
      try {
        const saved = JSON.parse(localStorage.getItem(LAST_SELECTION_KEY) ?? "{}");
        if (workspace.projects.some((p) => p.id === saved.projectId)) projectId = saved.projectId;
        if (workspace.threads.some((t) => t.id === saved.threadId)) threadId = saved.threadId;
      } catch {
        // ignore a corrupt saved selection
      }
      projectId ??= workspace.projects[0]?.id ?? null;
      set({
        loaded: true,
        projects: workspace.projects,
        threads: workspace.threads,
        agentName: agent.name,
        activeProjectId: projectId,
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
      set((s) => ({
        projects: s.projects.some((p) => p.id === project.id) ? s.projects : [...s.projects, project],
        activeProjectId: project.id,
        activeThreadId: null,
        expanded: { ...s.expanded, [project.id]: true },
      }));
      rememberSelection(project.id, null);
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
          threads: s.threads.filter((t) => t.projectId !== projectId),
          activeProjectId: removedActive ? (projects[0]?.id ?? null) : s.activeProjectId,
          activeThreadId: removedActive ? null : s.activeThreadId,
        };
      });
    } catch (e) {
      reportError(e);
    }
  },

  selectProject: (projectId) => {
    set((s) => ({
      activeProjectId: projectId,
      activeThreadId: s.threads.find((t) => t.id === s.activeThreadId)?.projectId === projectId ? s.activeThreadId : null,
    }));
    rememberSelection(projectId, get().activeThreadId);
  },

  toggleProject: (projectId) => {
    set((s) => ({ expanded: { ...s.expanded, [projectId]: !s.expanded[projectId] } }));
  },

  createThread: async (projectId) => {
    const target = projectId ?? get().activeProjectId;
    if (!target) return null;
    try {
      const thread = await api.createThread(target);
      set((s) => ({
        threads: [...s.threads, thread],
        messages: { ...s.messages, [thread.id]: [] },
        activeProjectId: target,
        activeThreadId: thread.id,
        expanded: { ...s.expanded, [target]: true },
      }));
      rememberSelection(target, thread.id);
      return thread;
    } catch (e) {
      reportError(e);
      return null;
    }
  },

  selectThread: async (threadId) => {
    const thread = get().threads.find((t) => t.id === threadId);
    if (!thread) return;
    set({ activeThreadId: threadId, activeProjectId: thread.projectId });
    rememberSelection(thread.projectId, threadId);
    if (get().messages[threadId]) return;
    try {
      const messages = await api.getThreadMessages(threadId);
      set((s) => ({ messages: { ...s.messages, [threadId]: messages } }));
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

  sendMessage: async (text) => {
    let threadId = get().activeThreadId;
    if (!threadId) {
      const created = await get().createThread();
      if (!created) return false;
      threadId = created.id;
    }
    const id = threadId;
    set((s) => ({ sending: { ...s.sending, [id]: true } }));
    try {
      const result = await api.sendMessage(id, text);
      set((s) => ({
        threads: upsertThread(s.threads, result.thread),
        messages: { ...s.messages, [id]: [...(s.messages[id] ?? []), ...result.messages] },
      }));
      return true;
    } catch (e) {
      reportError(e);
      return false;
    } finally {
      set((s) => ({ sending: { ...s.sending, [id]: false } }));
    }
  },
}));

export function useActiveProject() {
  return useWorkspace((s) => s.projects.find((p) => p.id === s.activeProjectId) ?? null);
}

export function useActiveThread() {
  return useWorkspace((s) => s.threads.find((t) => t.id === s.activeThreadId) ?? null);
}
