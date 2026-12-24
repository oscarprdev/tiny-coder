import { create } from "zustand";
import * as api from "../lib/commands";
import { toAppError } from "../lib/ipc";
import { omit } from "../lib/omit";
import type { ActivityEvent, Bot, BotInput } from "../lib/types";
import { reportError } from "./toasts";
import { putThread, useWorkspace } from "./workspace";

interface BotsState {
  /** Null until read. */
  list: Bot[] | null;
  error: string | null;
  /** The last event of each project that has a bot. */
  latest: Record<string, ActivityEvent>;
  /** The open form: of the bot `id`, or of a new one when null. */
  form: { id: string | null } | null;
  /** What is typed in a form and not saved, by the bot's id or "new". */
  drafts: Record<string, BotInput>;

  /** Listens to what happens, then reads the bots. */
  load: () => Promise<void>;
  openForm: (id: string | null) => void;
  closeForm: () => void;
  /** Null drops it. */
  setDraft: (key: string, draft: BotInput | null) => void;
  /** Throws what Rust refuses, for the form to show. */
  save: (id: string | null, input: BotInput) => Promise<Bot>;
  /** Shows its chat, or its form while it has no project to have one in. */
  open: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  forgetProject: (projectId: string) => void;
}

let loading: Promise<void> | null = null;

export const useBots = create<BotsState>((set, get) => {
  const adopt = (bot: Bot) =>
    set(({ list }) => ({
      list: list && (list.some((b) => b.id === bot.id) ? list.map((b) => (b.id === bot.id ? bot : b)) : [...list, bot]),
    }));

  /** Keeps the newest, as a read can be behind the watch. */
  const tell = (event: ActivityEvent) =>
    set((s) =>
      (s.latest[event.projectId]?.id ?? 0) < event.id ? { latest: { ...s.latest, [event.projectId]: event } } : s,
    );

  return {
    list: null,
    error: null,
    latest: {},
    form: null,
    drafts: {},

    load: () =>
      (loading ??= (async () => {
        set({ error: null });
        try {
          await api.activityWatch(tell);
          const list = await api.listBots();
          set({ list });
          const projects = new Set(list.flatMap((b) => b.projects.map((p) => p.projectId)));
          for (const id of projects) {
            // Without its past a card only says less.
            void api.listActivity(id).then(
              (events) => events.slice(-1).forEach(tell),
              (e) => console.warn("activity not read", e),
            );
          }
        } catch (e) {
          set({ error: toAppError(e).message });
        } finally {
          loading = null;
        }
      })()),

    openForm: (id) => set({ form: { id } }),
    closeForm: () => set({ form: null }),
    setDraft: (key, draft) => set((s) => ({ drafts: draft ? { ...s.drafts, [key]: draft } : omit(s.drafts, [key]) })),

    save: async (id, input) => {
      const { bot, thread } = await api.saveBot(id, input);
      get().setDraft(id ?? "new", null);
      adopt(bot);
      if (thread) putThread(thread);
      // With no list to add it to, read it: after a read under way, which may be older.
      if (get().list === null) void (loading ?? Promise.resolve()).then(get().load);
      return bot;
    },

    open: async (id) => {
      if (get().list?.find((b) => b.id === id)?.projects.length === 0) return set({ form: { id } });
      try {
        const former = get().list?.find((b) => b.id === id)?.threadId;
        const { bot, thread } = await api.openBot(id);
        adopt(bot);
        if (!thread) return;
        putThread(thread);
        // Rust made the one replaced an ordinary thread.
        if (former && former !== thread.id) {
          useWorkspace.setState((s) => ({ threads: s.threads.map((t) => (t.id === former ? { ...t, botId: null } : t)) }));
        }
        await useWorkspace.getState().selectThread(thread.id);
      } catch (e) {
        reportError(e);
      }
    },

    remove: async (id) => {
      const chat = get().list?.find((b) => b.id === id)?.threadId;
      try {
        // First, so its tools stop at once.
        await api.deleteBot(id);
      } catch (e) {
        return reportError(e);
      }
      set((s) => ({ list: s.list && s.list.filter((b) => b.id !== id) }));
      get().setDraft(id, null);
      const workspace = useWorkspace.getState();
      if (chat && workspace.threads.some((t) => t.id === chat)) await workspace.deleteThread(chat);
    },

    forgetProject: (projectId) =>
      set((s) => ({
        list: s.list && s.list.map((b) => ({ ...b, projects: b.projects.filter((p) => p.projectId !== projectId) })),
        latest: omit(s.latest, [projectId]),
      })),
  };
});
