import { create } from "zustand";
import { applyEvent, endedRuns, goingRuns, placeAll, runningRuns, runNotice, runTitle, withRunFolders, type AutomationFilter, type AutomationForm } from "../lib/automations";
import type { GalleryFilter } from "../lib/automationGallery";
import * as api from "../lib/commands";
import { toAppError } from "../lib/ipc";
import { omit } from "../lib/omit";
import { linkedTo } from "../lib/templateRegistration";
import type { Automation, AutomationEvent, AutomationInput, AutomationRun } from "../lib/types";
import { pushTurnEvent } from "./live";
import { reportError, useToasts } from "./toasts";
import type { TemplateId } from "../lib/automationTemplates";
import { useUi } from "./ui";
import { addWorktrees, endFollowedTurn, followRunning, followTurn, releaseFollowed, useWorkspace } from "./workspace";
import { useBots } from "./bots";

/** The key a form's draft is kept under. */
export const draftKey = (id: string | null) => id ?? "new";

interface AutomationsState {
  /** As `placeAll` leaves it: a linked one is where its workflow runs. Null until read. */
  list: Automation[] | null;
  error: string | null;
  /** The templates that are, or were, an automation; null until read. */
  registered: string[] | null;
  /** The one whose dialog is open. */
  open: string | null;
  /** Another opened from that dialog, as one linked to it, in a second one over it. */
  openOver: string | null;
  /** The template whose dialog is open. */
  template: TemplateId | null;
  /** The head of the workflow whose link dialog is open. */
  workflow: string | null;
  /** The finished run whose report is open: as it was then, which it no longer changes. */
  report: { automationId: string; run: AutomationRun } | null;
  /** Forms typed in and not saved, kept in memory so closing one loses nothing. */
  drafts: Record<string, AutomationForm>;
  /** The panel's list. */
  query: string;
  filter: AutomationFilter;
  /** The gallery's, which has a search of its own. Its filters and search combine. */
  gallery: GalleryFilter;
  galleryProject: string | null;
  galleryQuery: string;
  /** Counted from 0. */
  galleryPage: number;
  /** How many times a page was turned, for the cards to know it from a change under them. */
  galleryTurn: number;
  /** What each is waiting on. */
  busy: Record<string, "run" | "status" | "delete">;
  /** The runs each was last told to stop. It is stopping while one of those still runs. */
  stopping: Record<string, string[]>;

  /** Listens to what Rust does, then reads the list, so nothing falls between. */
  load: () => Promise<void>;
  /** Over the open one when there is one. Going back to that one only closes what is over it. */
  openDialog: (id: string) => void;
  closeOver: () => void;
  openReport: (automationId: string, run: AutomationRun) => void;
  openTemplate: (id: TemplateId) => void;
  openWorkflow: (id: string) => void;
  closeWorkflow: () => void;
  /** The dialogs and the report. */
  close: () => void;
  /** Only the report, which may lie over the automation's dialog. */
  closeReport: () => void;
  setQuery: (query: string) => void;
  setFilter: (filter: AutomationFilter) => void;
  /** These three go back to the first page. */
  setGallery: (filter: GalleryFilter) => void;
  setGalleryProject: (projectId: string | null) => void;
  setGalleryQuery: (query: string) => void;
  turnGalleryPage: (page: number) => void;
  /** Keeps to the last page once the one on screen is gone. */
  clampGalleryPage: (page: number) => void;
  /** No project nor search, from the first page: all of them, else those of `filter`. */
  resetGallery: (filter?: GalleryFilter) => void;
  setDraft: (key: string, form: AutomationForm | null) => void;
  /** Throws what Rust refuses, for the form to show. */
  save: (id: string | null, input: AutomationInput, draft?: string) => Promise<Automation>;
  /** Makes a template an automation unless it was one before. Throws what Rust refuses. */
  registerTemplate: (template: string, input: AutomationInput) => Promise<void>;
  runNow: (id: string) => Promise<void>;
  /** Not `busy`: a stop takes a while, and Delete works meanwhile. */
  stop: (id: string) => void;
  setPaused: (id: string, paused: boolean) => Promise<void>;
  /** Throws what Rust refuses, for the dialog to show. */
  setLinks: (id: string, links: string[]) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

let loading: Promise<void> | null = null;
/** Events that came while the list was being read, which may be older than them. */
const early: AutomationEvent[] = [];
/** Deleted here: an event already on its way must not bring one back. */
const deleted = new Set<string>();

const withEvent = (list: Automation[], event: AutomationEvent) => placeAll(applyEvent(list, event));

export const useAutomations = create<AutomationsState>((set, get) => {
  /** Takes what a save or a change of status returns. The runs are the events' to tell, which may be ahead. */
  const adopt = (automation: Automation) => {
    set((s) => {
      const known = s.list?.find((a) => a.id === automation.id);
      // Saving stamps the folder on runs that didn't say it.
      const next = { ...automation, runs: known ? withRunFolders(known.runs, automation.runs) : automation.runs };
      return { list: s.list && withEvent(s.list, { kind: "changed", automation: next }) };
    });
  };

  const forget = (ids: string[]) => {
    set((s) => ({
      list: s.list && withEvent(s.list, { kind: "removed", ids }),
      drafts: omit(s.drafts, ids),
      open: s.open && ids.includes(s.open) ? null : s.open,
      openOver: [s.open, s.openOver].some((id) => id && ids.includes(id)) ? null : s.openOver,
      report: s.report && ids.includes(s.report.automationId) ? null : s.report,
      workflow: s.workflow && ids.includes(s.workflow) ? null : s.workflow,
    }));
  };

  /** A toast for a run that ended while the user looks at something else. Rust notifies when unfocused. */
  const announce = (before: Automation, after: Automation) => {
    for (const run of endedRuns(before, after)) {
      // A skipped run's thread is busy with another turn, which goes on. So is one with another
      // run going, as the next step of a workflow.
      const goesOn = get().list?.some((a) => a.runs.some((r) => r.status === "running" && r.threadId === run.threadId));
      if (run.threadId && run.status !== "skipped" && !goesOn) releaseFollowed(run.threadId);
      const notice = runNotice(run, after.notify);
      if (!notice || !document.hasFocus()) continue;
      const view = useUi.getState().mainView;
      const onScreen =
        view === "automations"
          ? [get().open, get().openOver].includes(after.id)
          : view === "thread" && run.threadId !== null && useWorkspace.getState().activeThreadId === run.threadId;
      if (onScreen) continue;
      const title = runTitle(after, run, (id) => useWorkspace.getState().projects.find((p) => p.id === id)?.name);
      useToasts.getState().show(title, notice);
    }
  };

  const onEvent = (event: AutomationEvent) => {
    switch (event.kind) {
      case "worktreeAdded":
        return addWorktrees([event.worktree]);
      case "botChanged":
        return useBots.getState().adopt(event.bot);
      case "turnStarted":
        // It would bring back a thread that went with its automation, which in a workflow is
        // the head, not the step.
        if (event.thread.automationId && deleted.has(event.thread.automationId)) return;
        return followTurn(event.thread, event.messages, event.worktree);
      case "turn":
        return pushTurnEvent(event.threadId, event.event);
      case "turnEnded":
        return endFollowedTurn(event.threadId, event.thread, event.messages, event.completed, event.continues);
      case "removed":
        for (const id of event.ids) deleted.add(id);
        if (get().list === null) early.push(event);
        return forget(event.ids);
      case "changed": {
        if (deleted.has(event.automation.id)) return;
        const { list } = get();
        if (list === null) return void early.push(event);
        const next = withEvent(list, event);
        const known = (a: Automation) => a.id === event.automation.id;
        const [before, after] = [list.find(known), next.find(known)];
        set({ list: next });
        if (before && after) announce(before, after);
      }
    }
  };

  /** Runs one action of an automation, marked busy meanwhile. */
  const act = async (id: string, what: "run" | "status" | "delete", action: () => Promise<void>) => {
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
    registered: null,
    open: null,
    openOver: null,
    report: null,
    template: null,
    workflow: null,
    drafts: {},
    query: "",
    filter: "all",
    gallery: "all",
    galleryProject: null,
    galleryQuery: "",
    galleryPage: 0,
    galleryTurn: 0,
    busy: {},
    stopping: {},

    load: () =>
      (loading ??= (async () => {
        set({ error: null });
        try {
          await api.automationsWatch(onEvent);
          set({ registered: await api.listRegisteredTemplates() });
          const read = await api.listAutomations();
          const list = placeAll(early.splice(0).reduce(applyEvent, read));
          set({ list });
          for (const run of list.flatMap(runningRuns)) {
            if (run.threadId) void followRunning(run.threadId, run.startedAt);
          }
        } catch (e) {
          set({ error: toAppError(e).message });
        } finally {
          loading = null;
        }
      })()),

    openDialog: (id) => set((s) => (s.open === null || s.open === id ? { open: id, openOver: null } : { openOver: id })),
    closeOver: () => set({ openOver: null }),
    openReport: (automationId, run) => set({ report: { automationId, run } }),
    openTemplate: (template) => set({ template }),
    openWorkflow: (workflow) => set({ workflow }),
    closeWorkflow: () => set({ workflow: null }),
    close: () => set({ open: null, openOver: null, report: null, template: null, workflow: null }),
    closeReport: () => set({ report: null }),
    setQuery: (query) => set({ query }),
    setFilter: (filter) => set({ filter }),
    setGallery: (gallery) => set({ gallery, galleryPage: 0 }),
    setGalleryProject: (galleryProject) => set({ galleryProject, galleryPage: 0 }),
    setGalleryQuery: (galleryQuery) => set({ galleryQuery, galleryPage: 0 }),
    turnGalleryPage: (galleryPage) => set((s) => ({ galleryPage, galleryTurn: s.galleryTurn + 1 })),
    clampGalleryPage: (galleryPage) => set({ galleryPage }),
    resetGallery: (gallery = "all") => set({ gallery, galleryProject: null, galleryQuery: "", galleryPage: 0 }),
    setDraft: (key, form) => set((s) => ({ drafts: form ? { ...s.drafts, [key]: form } : omit(s.drafts, [key]) })),

    save: async (id, input, draft = draftKey(id)) => {
      const saved = await api.saveAutomation(id, input);
      adopt(saved);
      set((s) => ({ drafts: omit(s.drafts, [draft]) }));
      return saved;
    },

    registerTemplate: async (template, input) => {
      const created = await api.registerAutomationTemplate(template, input);
      const made = created ?? linkedTo(get().list ?? [], template, input.prompt);
      if (made && !deleted.has(made.id)) adopt(made);
      set((s) => ({ registered: [...(s.registered ?? []), template] }));
    },

    // Its events tell what it does.
    runNow: (id) => act(id, "run", async () => void (await api.runAutomation(id))),
    stop: (id) => {
      const list = get().list ?? [];
      const automation = list.find((a) => a.id === id);
      const runs = automation ? goingRuns(automation, list) : [];
      const threads = runs.flatMap((run) => run.threadId ?? []);
      if (threads.length === 0) return;
      set((s) => ({ stopping: { ...s.stopping, [id]: runs.map((run) => run.id) } }));
      for (const thread of threads) void useWorkspace.getState().stopTurn(thread);
    },
    setPaused: (id, paused) => act(id, "status", async () => adopt(await api.setAutomationPaused(id, paused))),
    setLinks: async (id, links) => adopt(await api.setAutomationLinks(id, links)),
    remove: (id) =>
      act(id, "delete", async () => {
        await useWorkspace.getState().deleteAutomation(id);
        deleted.add(id);
        forget([id]);
      }),
  };
});
