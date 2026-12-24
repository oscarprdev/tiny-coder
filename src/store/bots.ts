import { create } from "zustand";
import { afterAnswer, ORCHESTRATOR, withoutProject } from "../lib/bots";
import * as api from "../lib/commands";
import { toAppError } from "../lib/ipc";
import { omit } from "../lib/omit";
import type { ActivityEvent, Bot, BotChat, BotInput, ThreadSummary } from "../lib/types";
import { reportError } from "./toasts";
import { useUi } from "./ui";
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
  /** Why a bot's chat could not be opened, by its id. */
  errors: Record<string, string>;
  /** The bot just picked, whose composer takes the focus once it is there. */
  focus: string | null;
  /** The bot of each answer under way: its form waits to be saved. */
  answering: string[];
  /** Those being deleted, listed until their chat is gone too so it stays out of the tree. */
  removing: string[];
  /** Adds or replaces one Rust made or changed. */
  adopt: (bot: Bot) => void;
  /** Shows its chat in the panel, or its form while it has no project to have one in. */
  open: (id: string) => Promise<void>;
  /** Makes sure it has a chat; `read` is how it is asked for. */
  loadChat: (id: string, read?: () => Promise<BotChat>) => Promise<void>;
  /** Shows the view a bot's chat is in. */
  show: (thread: ThreadSummary) => Promise<void>;
  /** Allows or denies what was asked for it, at once. */
  answer: (botId: string, requestId: string, allow: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
  forgetProject: (projectId: string) => void;
}

let loading: Promise<void> | null = null;
/** The chats being opened, by bot. */
const opening = new Map<string, Promise<void>>();

export const useBots = create<BotsState>((set, get) => {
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
    errors: {},
    focus: null,
    answering: [],
    removing: [],

    adopt: (bot) => {
      // With no list to add it to, read it: after a read under way, which may be older.
      if (get().list === null) return void (loading ?? Promise.resolve()).then(get().load);
      const former = get().list?.find((b) => b.id === bot.id)?.threadId;
      // Rust made the one replaced an ordinary thread.
      if (former && former !== bot.threadId) {
        useWorkspace.setState((s) => ({ threads: s.threads.map((t) => (t.id === former ? { ...t, botId: null } : t)) }));
      }
      set(({ list }) => ({
        list: list && (list.some((b) => b.id === bot.id) ? list.map((b) => (b.id === bot.id ? bot : b)) : [...list, bot]),
      }));
    },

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
      get().adopt(bot);
      if (thread) putThread(thread);
      return bot;
    },

    open: async (id) => {
      if (id !== ORCHESTRATOR && get().list?.find((b) => b.id === id)?.projects.length === 0) return set({ form: { id } });
      useUi.getState().openBotsPanel(id);
      // The click leaves the field in use, so one in use when the chat is there was gone to since.
      (document.activeElement as HTMLElement | null)?.blur();
      set({ focus: id });
      await get().loadChat(id);
    },

    loadChat: (id, read = () => api.openBot(id)) => {
      const under = opening.get(id);
      if (under) return under;
      set((s) => ({ errors: omit(s.errors, [id]) }));
      const done = read()
        .then(({ bot, thread }) => {
          // Before the bot, so a chat it names is there.
          if (thread) putThread(thread);
          get().adopt(bot);
        })
        .catch((e) =>
          set((s) => ({ errors: { ...s.errors, [id]: toAppError(e).message }, focus: s.focus === id ? null : s.focus })),
        )
        .finally(() => opening.delete(id));
      opening.set(id, done);
      return done;
    },

    show: async (thread) => {
      // The orchestrator's chat is the view itself.
      if (!thread.projectId || !thread.botId) return useUi.getState().showBots();
      await get().open(thread.botId);
    },

    answer: async (botId, requestId, allow) => {
      const before = get().list?.find((b) => b.id === botId);
      set((s) => ({ answering: [...s.answering, botId] }));
      try {
        const { bot, thread } = await api.answerBotRequest(botId, requestId, allow);
        const draft = get().drafts[botId];
        if (draft && before) get().setDraft(botId, afterAnswer(draft, before, bot));
        if (thread) putThread(thread);
        get().adopt(bot);
      } catch (e) {
        reportError(e);
      } finally {
        set((s) => {
          const at = s.answering.indexOf(botId);
          return { answering: s.answering.filter((_, i) => i !== at) };
        });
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
      useUi.getState().forgetBotPanel(id);
      set((s) => ({ removing: [...s.removing, id] }));
      get().setDraft(id, null);
      const has = () => useWorkspace.getState().threads.some((t) => t.id === chat);
      if (chat && has()) await useWorkspace.getState().deleteThread(chat);
      // Not deleted, it is an ordinary thread.
      if (chat && has()) {
        useWorkspace.setState((s) => ({ threads: s.threads.map((t) => (t.id === chat ? { ...t, botId: null } : t)) }));
      }
      set((s) => ({ list: s.list && s.list.filter((b) => b.id !== id), removing: s.removing.filter((r) => r !== id) }));
    },

    forgetProject: (projectId) =>
      set((s) => ({
        list: s.list && s.list.map((b) => withoutProject(b, projectId)),
        latest: omit(s.latest, [projectId]),
      })),
  };
});

// A pick left behind with the view must not take the focus on the way back.
useUi.subscribe((now, before) => {
  if (before.mainView === "bots" && now.mainView !== "bots") useBots.setState({ focus: null });
});
