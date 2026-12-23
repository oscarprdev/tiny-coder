import { create } from "zustand";
import * as api from "../lib/commands";
import { omit } from "../lib/omit";
import type { CustomAction } from "../lib/types";
import { useGit } from "./git";
import { reportError, useToasts } from "./toasts";
import { placeLabel } from "./workspace";

interface CustomActionsState {
  /** Null until read. */
  items: CustomAction[] | null;
  /** The last read failed. */
  failed: boolean;
  /** The ids of the actions running in each folder that has any. */
  running: Record<string, string[]>;
  /** Reads the actions, once. After a failure it tries again. */
  load: () => Promise<void>;
  /** Creates an action when `id` is null. Rejects with why it was refused. */
  save: (id: string | null, title: string, command: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** Runs an action in a folder and toasts how it went. */
  run: (rootId: string, action: CustomAction) => Promise<void>;
  stop: (rootId: string, id: string) => void;
}

let loading: Promise<void> | null = null;

export const useCustomActions = create<CustomActionsState>((set, get) => ({
  items: null,
  failed: false,
  running: {},

  load: () => {
    if (get().items) return Promise.resolve();
    if (loading) return loading;
    set({ failed: false });
    loading = api
      .listCustomActions()
      .then(
        (items) => set({ items }),
        () => set({ failed: true }),
      )
      .finally(() => {
        loading = null;
      });
    return loading;
  },

  save: async (id, title, command) => {
    // Read first, so a read under way can't drop what is saved.
    await get().load();
    const saved = await api.saveCustomAction(id, title, command);
    set(({ items }) => ({
      items: items && (id ? items.map((a) => (a.id === id ? saved : a)) : [...items, saved]),
    }));
    // The read failed: a list of only this one would hide the others, so it is read again.
    if (!get().items) void get().load();
  },

  remove: async (id) => {
    try {
      await api.deleteCustomAction(id);
      set(({ items }) => ({ items: items?.filter((a) => a.id !== id) ?? null }));
    } catch (e) {
      reportError(e);
    }
  },

  run: async (rootId, action) => {
    if (get().running[rootId]?.includes(action.id)) return;
    set((s) => ({ running: { ...s.running, [rootId]: [...(s.running[rootId] ?? []), action.id] } }));
    // Said before it runs: the command may switch the branch, and the folder may be removed.
    const place = placeLabel(rootId, useGit.getState().byProject[rootId]?.overview?.branch ?? null);
    try {
      const end = await api.runCustomAction(rootId, action.id);
      useToasts.getState().show(`${end === "stopped" ? "Stopped" : "Ran"} ${action.title}`, place);
    } catch (e) {
      reportError(e, [`${action.title} failed`, place].filter(Boolean).join(" · "));
    } finally {
      set((s) => {
        const left = (s.running[rootId] ?? []).filter((id) => id !== action.id);
        return { running: left.length ? { ...s.running, [rootId]: left } : omit(s.running, [rootId]) };
      });
      // It may have changed files or the branch, also when it failed.
      await useGit.getState().reread(rootId);
    }
  },

  stop: (rootId, id) => {
    api.stopCustomAction(rootId, id).catch(reportError);
  },
}));
