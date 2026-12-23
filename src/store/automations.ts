import { create } from "zustand";
import { applyEvent, endedRuns, newForm, runningRun, runNotice, type AutomationFilter, type AutomationForm } from "../lib/automations";
import * as api from "../lib/commands";
import { toAppError } from "../lib/ipc";
import { omit } from "../lib/omit";
import { localZone } from "../lib/schedule";
import type { Automation, AutomationEvent, AutomationInput } from "../lib/types";
import { pushTurnEvent } from "./live";
import { modelFor } from "./models";
import { reportError, useToasts } from "./toasts";
import { useUi } from "./ui";
import { endFollowedTurn, followRunning, followTurn, releaseFollowed, useWorkspace } from "./workspace";

/** What the pane beside the list shows. A form without an `id` is a new automation's. */
export type AutomationOpen = { kind: "detail"; id: string } | { kind: "form"; id: string | null } | null;

/** The key a form's draft is kept under. */
export const draftKey = (id: string | null) => id ?? "new";

/** A new automation's form: the folder on screen, and what a new thread would run with. */
export function defaultForm(): AutomationForm {
  const { activeProjectId, activeWorktreeId } = useWorkspace.getState();
  const { lastEffort, lastPermission } = useUi.getState();
  return newForm({
    timezone: localZone(),
    projectId: activeProjectId,
    worktreeId: activeWorktreeId,
    model: modelFor(undefined),
    effort: lastEffort,
    permission: lastPermission,
  });
}

interface AutomationsState {
  /** Null until read. */
  list: Automation[] | null;
  error: string | null;
  open: AutomationOpen;
  /** Forms typed in and not saved, kept in memory so closing one loses nothing. */
  drafts: Record<string, AutomationForm>;
  query: string;
  filter: AutomationFilter;
  /** What each is waiting on. */
  busy: Record<string, "run" | "pause" | "delete">;

  /** Listens to what Rust does, then reads the list, so nothing falls between. */
  load: () => Promise<void>;
  openDetail: (id: string) => void;
  openForm: (id: string | null) => void;
  /** A new automation's form with a name and a prompt already written. */
  startFrom: (starter: Pick<AutomationForm, "name" | "prompt">) => void;
  close: () => void;
  setQuery: (query: string) => void;
  setFilter: (filter: AutomationFilter) => void;
  setDraft: (key: string, form: AutomationForm | null) => void;
  /** Throws what Rust refuses, for the form to show. */
  save: (id: string | null, input: AutomationInput) => Promise<void>;
  runNow: (id: string) => Promise<void>;
  setPaused: (id: string, paused: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

let loading: Promise<void> | null = null;
/** Events that came while the list was being read, which may be older than them. */
const early: AutomationEvent[] = [];
/** Deleted here: an event already on its way must not bring one back. */
const deleted = new Set<string>();

export const useAutomations = create<AutomationsState>((set, get) => {
  /** Takes what a save or a pause returns. The runs are the events' to tell, which may be ahead. */
  const adopt = (automation: Automation) => {
    set((s) => {
      const known = s.list?.find((a) => a.id === automation.id);
      const next = { ...automation, runs: known?.runs ?? automation.runs };
      return { list: s.list && applyEvent(s.list, { kind: "changed", automation: next }) };
    });
  };

  const forget = (ids: string[]) => {
    set((s) => ({
      list: s.list && applyEvent(s.list, { kind: "removed", ids }),
      drafts: omit(s.drafts, ids),
      open: s.open?.id && ids.includes(s.open.id) ? null : s.open,
    }));
  };

  /** A toast for a run that ended while the user looks at something else. Rust notifies when unfocused. */
  const announce = (before: Automation, after: Automation) => {
    for (const run of endedRuns(before, after)) {
      // A skipped run's thread is busy with another turn, which goes on.
      if (run.threadId && run.status !== "skipped") releaseFollowed(run.threadId);
      const notice = runNotice(run, after.notify);
      if (!notice || !document.hasFocus()) continue;
      const { open } = get();
      const onScreen =
        useUi.getState().mainView === "automations"
          ? open?.kind === "detail" && open.id === after.id
          : run.threadId !== null && useWorkspace.getState().activeThreadId === run.threadId;
      if (!onScreen) useToasts.getState().show(after.name, notice);
    }
  };

  const onEvent = (event: AutomationEvent) => {
    switch (event.kind) {
      case "turnStarted":
        return followTurn(event.thread, event.messages);
      case "turn":
        return pushTurnEvent(event.threadId, event.event);
      case "turnEnded":
        return endFollowedTurn(event.threadId, event.thread, event.messages, event.completed);
      case "removed":
        for (const id of event.ids) deleted.add(id);
        if (get().list === null) early.push(event);
        return forget(event.ids);
      case "changed": {
        if (deleted.has(event.automation.id)) return;
        const { list } = get();
        if (list === null) return void early.push(event);
        const before = list.find((a) => a.id === event.automation.id);
        set({ list: applyEvent(list, event) });
        if (before) announce(before, event.automation);
      }
    }
  };

  /** Runs one action of an automation, marked busy meanwhile. */
  const act = async (id: string, what: "run" | "pause" | "delete", action: () => Promise<void>) => {
    if (get().busy[id]) return;
    set((s) => ({ busy: { ...s.busy, [id]: what } }));
    try {
      await action();
    } catch (e) {
      reportError(e);
    } finally {
      set((s) => ({ busy: omit(s.busy, [id]) }));
    }
  };

  return {
    list: null,
    error: null,
    open: null,
    drafts: {},
    query: "",
    filter: "all",
    busy: {},

    load: () =>
      (loading ??= (async () => {
        set({ error: null });
        try {
          await api.automationsWatch(onEvent);
          const read = await api.listAutomations();
          const list = early.splice(0).reduce(applyEvent, read);
          set({ list });
          for (const automation of list) {
            const run = runningRun(automation);
            if (run?.threadId) void followRunning(run.threadId, run.startedAt);
          }
        } catch (e) {
          set({ error: toAppError(e).message });
        } finally {
          loading = null;
        }
      })()),

    openDetail: (id) => set({ open: { kind: "detail", id } }),
    openForm: (id) => set({ open: { kind: "form", id } }),
    startFrom: (starter) =>
      set((s) => ({ drafts: { ...s.drafts, new: { ...defaultForm(), ...starter } }, open: { kind: "form", id: null } })),
    close: () => set({ open: null }),
    setQuery: (query) => set({ query }),
    setFilter: (filter) => set({ filter }),
    setDraft: (key, form) => set((s) => ({ drafts: form ? { ...s.drafts, [key]: form } : omit(s.drafts, [key]) })),

    save: async (id, input) => {
      const saved = await api.saveAutomation(id, input);
      adopt(saved);
      set((s) => ({
        drafts: omit(s.drafts, [draftKey(id)]),
        // Only if the user is still on that form.
        open: s.open?.kind === "form" && s.open.id === id ? { kind: "detail", id: saved.id } : s.open,
      }));
    },

    // Its events tell what it does.
    runNow: (id) => act(id, "run", async () => void (await api.runAutomation(id))),
    setPaused: (id, paused) => act(id, "pause", async () => adopt(await api.setAutomationPaused(id, paused))),
    remove: (id) =>
      act(id, "delete", async () => {
        await api.deleteAutomation(id);
        deleted.add(id);
        forget([id]);
      }),
  };
});
