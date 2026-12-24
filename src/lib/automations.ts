// What the Automations view reads off an automation. Pure, so it can be tested with `node --test`.
import { neededPermission, type AutomationTemplate } from "./automationTemplates.ts";
import { isBelow } from "./permission.ts";
import { providerOf } from "./providers.ts";
import { DEFAULT_SCHEDULE, fromCron, timeUntil, toCron, type Schedule } from "./schedule.ts";
import type { Automation, AutomationBranch, AutomationEvent, AutomationInput, AutomationRun, AutomationTarget, Permission } from "./types";

export type AutomationState = "running" | "failed" | "stopped" | "scheduled";
export type AutomationFilter = "all" | "running" | "failed";

/** A folder, whatever thread is kept there. */
export type Folder = Pick<AutomationTarget, "projectId" | "worktreeId">;

/** How far ahead the Upcoming list looks. */
export type UpcomingWindow = "day" | "week" | "month";

const DAY_MS = 24 * 60 * 60 * 1000;
export const UPCOMING_MS: Record<UpcomingWindow, number> = { day: DAY_MS, week: 7 * DAY_MS, month: 30 * DAY_MS };

/** How the folders are saved, and typed in a form, which may have no project yet. */
interface Targets {
  projectId: string | null;
  worktreeId: string | null;
  threadId: string | null;
  moreTargets?: AutomationTarget[];
}

/** Every folder it runs in, the first one first. */
export function targetsOf({ projectId, worktreeId, threadId, moreTargets = [] }: Targets): AutomationTarget[] {
  return projectId === null ? [] : [{ projectId, worktreeId, threadId }, ...moreTargets];
}

/** `targets` as they are saved: the first one apart. */
export function withTargets([first, ...moreTargets]: AutomationTarget[]): Required<Targets> {
  const { projectId = null, worktreeId = null, threadId = null } = first ?? {};
  return { projectId, worktreeId, threadId, moreTargets };
}

const sameFolder = (a: Folder, b: Folder) => a.projectId === b.projectId && a.worktreeId === b.worktreeId;

/**
 * The folders once `folder` is picked: without it when it was one of several, else with it, in the
 * place of its project's other folder or last.
 */
export function toggleTarget(targets: AutomationTarget[], { projectId, worktreeId }: Folder): AutomationTarget[] {
  const folder = { projectId, worktreeId, threadId: null };
  if (targets.some((t) => sameFolder(t, folder))) {
    return targets.length > 1 ? targets.filter((t) => !sameFolder(t, folder)) : targets;
  }
  const known = targets.some((t) => t.projectId === projectId);
  return known ? targets.map((t) => (t.projectId === projectId ? folder : t)) : [...targets, folder];
}

/**
 * What picking a branch changes. A new one is cut from main in a folder of its own, so it takes
 * projects rather than their worktrees, and has no thread to go on in.
 */
export function onBranch(form: Targets, branch: AutomationBranch) {
  if (branch === "current") return { branch };
  const projects = targetsOf(form).map(({ projectId }) => ({ projectId, worktreeId: null, threadId: null }));
  return { branch, reuseThread: false, ...withTargets(projects) };
}

/** The folder a run is in. */
export const runFolder = (a: Folder, run: AutomationRun): Folder =>
  run.projectId === undefined
    ? { projectId: a.projectId, worktreeId: a.worktreeId }
    : { projectId: run.projectId, worktreeId: run.worktreeId ?? null };

/** Whether its runs have to say where they were: it runs in several places, or one ran elsewhere. */
export const tellsFolders = (a: Automation) =>
  targetsOf(a).length > 1 || a.runs.some((run) => runFolder(a, run).projectId !== a.projectId);

/** `runs`, each with the folder that `saved` has for it and it doesn't say yet. */
export function withRunFolders(runs: AutomationRun[], saved: AutomationRun[]): AutomationRun[] {
  return runs.map((run) => {
    const { projectId, worktreeId } = saved.find((s) => s.id === run.id) ?? {};
    if (run.projectId !== undefined || projectId === undefined) return run;
    return { ...run, projectId, ...(worktreeId && { worktreeId }) };
  });
}

export const runningRuns = (a: Automation) => a.runs.filter((r) => r.status === "running");

export const runningRun = (a: Automation) => a.runs.find((r) => r.status === "running") ?? null;

/** The automations that run after `head`, saved or a form, in order, of those still there. */
export const stepsOf = (head: Pick<Automation, "links">, list: Automation[]): Automation[] =>
  (head.links ?? []).flatMap((id) => list.find((a) => a.id === id) ?? []);

/** What `placeAll` changed, as Rust has it. */
function asOwn({ own, ...a }: Automation): Automation {
  return { ...a, ...own };
}

/**
 * The first automation of the workflow `a` is linked in, as Rust's `root_of`: null when nothing links
 * it, or they go round in a circle.
 */
function rootOf(a: Automation, list: Automation[]): Automation | null {
  const parent = (id: string) => list.find((other) => other.links?.includes(id)) ?? null;
  const seen = new Set([a.id]);
  let root = parent(a.id);
  for (let at = root; at !== null; at = parent(at.id)) {
    if (seen.has(at.id)) return null;
    seen.add(at.id);
    root = at;
  }
  return root;
}

/**
 * The list with each linked one in the place it runs in, its workflow's, as Rust's `placed`. What it
 * has of its own is kept in `own`, so it can be done again on what it returns.
 */
export function placeAll(list: Automation[]): Automation[] {
  const saved = list.map((a) => (a.own ? asOwn(a) : a));
  return saved.map((a) => {
    const root = rootOf(a, saved);
    if (!root) return a;
    const { projectId, worktreeId, threadId, moreTargets = [], branch, reuseThread } = a;
    const targets = targetsOf(root).map((t) => ({ ...t, threadId: null }));
    return {
      ...a,
      ...withTargets(targets),
      projectId: root.projectId,
      branch: root.branch,
      reuseThread: false,
      // Those that don't say where they were go by its own folder.
      runs: a.runs.map((run) => (run.projectId === undefined ? { ...run, projectId, ...(worktreeId && { worktreeId }) } : run)),
      own: { projectId, worktreeId, threadId, moreTargets, branch, reuseThread },
    };
  });
}

/** Its runs going, and those of the steps that follow its runs: what keeps it at work. */
export function goingRuns(a: Automation, list: Automation[]): AutomationRun[] {
  const own = new Set(a.runs.map((run) => run.id));
  const steps = list.flatMap((other) =>
    runningRuns(other).filter((run) => run.workflowRunId !== undefined && own.has(run.workflowRunId)),
  );
  return [...runningRuns(a), ...steps];
}

/** How a step of a workflow went, the worst first: that one speaks for several folders. */
const RUN_STATES = ["running", "failed", "stopped", "completed"] as const;
export type RunState = (typeof RUN_STATES)[number];

export interface StepProgress {
  automation: Automation;
  /** Null while it was not reached. */
  state: RunState | null;
  run: AutomationRun | null;
}

function progressOf(automation: Automation, runs: AutomationRun[]): StepProgress {
  for (const state of RUN_STATES) {
    const run = runs.find((r) => r.status === state);
    if (run) return { automation, state, run };
  }
  return { automation, state: null, run: null };
}

/** How each step of `head` went in its last firing, and any older one still going, over all its folders. */
export function stepsProgress(head: Automation, list: Automation[]): StepProgress[] {
  // Its own firings: not those where it ran as a step, nor those that never ran.
  const ran = head.runs.filter((r) => r.workflowRunId === undefined && RUN_STATES.some((state) => state === r.status));
  const going = new Set(goingRuns(head, list).map((r) => r.workflowRunId ?? r.id));
  const fired = ran.filter((r) => r.startedAt === ran[0]?.startedAt || going.has(r.id));
  const ids = new Set(fired.map((r) => r.id));
  return stepsOf(head, list).map((step) =>
    progressOf(
      step,
      step.runs.filter((r) => r.workflowRunId !== undefined && ids.has(r.workflowRunId)),
    ),
  );
}

/** What is worth knowing of a step of the link dialog, after `previous`. */
export function linkNote(step: Automation, previous: Automation, list: Automation[]): string | null {
  if (providerOf(step.model) !== providerOf(previous.model)) return "Another provider: it starts without the conversation so far";
  return stepsOf(step, list).length > 0 ? "Its own links don't run here" : null;
}

/** Whether linking `steps` would run on a schedule something with Full access that `saved` doesn't run yet. */
export const asksFullAccess = (saved: string[], steps: Automation[]) =>
  steps.some((step) => step.permission === "full" && !saved.includes(step.id));

/** How many can be linked to one, as Rust allows. */
export const MAX_LINKS = 10;

/** `ids` without `id` when it is one of them, else with it last, while there is room. */
export function toggleLink(ids: string[], id: string): string[] {
  if (ids.includes(id)) return ids.filter((other) => other !== id);
  return ids.length < MAX_LINKS ? [...ids, id] : ids;
}

/** `ids` with `id` one place up (-1) or down (1), if there is one. */
export function movedBy(ids: string[], id: string, by: -1 | 1): string[] {
  const from = ids.indexOf(id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= ids.length) return ids;
  const next = ids.filter((other) => other !== id);
  next.splice(to, 0, id);
  return next;
}

/** Whether a folder of it has no run going, so there is something to start. `going` are its `goingRuns`. */
export const hasIdleTarget = (a: Automation, going = runningRuns(a)) => {
  const busy = going.map((run) => runFolder(a, run).projectId);
  return targetsOf(a).some((t) => !busy.includes(t.projectId));
};

const FINISHED = ["completed", "failed", "stopped"];

/**
 * The ids of those at work, each run counted once: a step's is its head's, while that one is there, as
 * it shows under it.
 */
export function atWork(list: Automation[]): Set<string> {
  const heads = new Map(list.flatMap((a) => a.runs.map((run) => [run.id, a.id])));
  return new Set(list.flatMap((a) => runningRuns(a).map((run) => heads.get(run.workflowRunId ?? "") ?? a.id)));
}

/** Those the Executions list is for: at work, or failed last and not running as a step. */
export function executionsOf(list: Automation[], filter: AutomationFilter = "all"): Automation[] {
  const working = atWork(list);
  return list.filter((a) => {
    const isAtWork = working.has(a.id);
    if (filter === "running") return isAtWork;
    const failed = lastOutcome(a) === "failed" && (isAtWork || runningRun(a) === null);
    return failed || (filter === "all" && isAtWork);
  });
}

/** Those that will run within `window` of `now`, soonest first: drafts and the running wait for nothing. */
export function upcomingAutomations(list: Automation[], window: UpcomingWindow, now: number): (Automation & { nextRunAt: number })[] {
  const until = now + UPCOMING_MS[window];
  return list
    .filter(
      (a): a is Automation & { nextRunAt: number } =>
        !a.paused && a.nextRunAt !== null && a.nextRunAt <= until && goingRuns(a, list).length === 0,
    )
    .sort((a, b) => a.nextRunAt - b.nextRunAt);
}

export interface PastRun {
  automation: Automation;
  run: AutomationRun;
}

/** Every run that went to an end, newest first: a missed or skipped one never ran. */
export function pastRuns(list: Automation[]): PastRun[] {
  return list
    .flatMap((automation) => automation.runs.filter((r) => FINISHED.includes(r.status)).map((run) => ({ automation, run })))
    .sort((a, b) => b.run.startedAt - a.run.startedAt);
}

/**
 * How it last ended, over the newest run of each of its folders that went to an end: a failure in
 * one is not hidden by another's success, nor is a stop.
 */
export function lastOutcome(a: Automation): "completed" | "failed" | "stopped" | null {
  const ends = targetsOf(a).map(
    ({ projectId }) => a.runs.find((r) => FINISHED.includes(r.status) && runFolder(a, r).projectId === projectId)?.status,
  );
  // A step runs in its head's folder, which may be none of its own, and one linked since it ran has
  // another place now.
  const last = a.runs.find((r) => FINISHED.includes(r.status));
  if (last && (last.workflowRunId !== undefined || a.own)) ends.push(last.status);
  return (["failed", "stopped", "completed"] as const).find((status) => ends.includes(status)) ?? null;
}

/** `going` are its `goingRuns`, for a head to be at work while its steps are. */
export function automationState(a: Automation, going = runningRuns(a)): AutomationState {
  if (going.length > 0) return "running";
  const last = lastOutcome(a);
  return last === "failed" || last === "stopped" ? last : "scheduled";
}

/** How long until its next run, or why there is none to wait for. */
export function timeLeft(a: Automation, now: number, going = runningRuns(a)): string {
  if (going.length > 0) return "Running";
  if (a.paused) return "Draft";
  return a.nextRunAt === null ? "Not scheduled" : timeUntil(a.nextRunAt, now);
}

/** What stands for the places of an automation: the first, how many more, and all of them. */
export function placesLabel([name = "", ...rest]: string[]) {
  return { name, more: rest.length > 0 ? `+${rest.length}` : "", all: [name, ...rest].join(", ") };
}

/** What a run is told under: its automation, and its project when that runs in several. */
export function runTitle(a: Automation, run: AutomationRun, projectName: (id: string) => string | undefined): string {
  const project = a.moreTargets?.length ? projectName(runFolder(a, run).projectId) : undefined;
  return project ? `${a.name} · ${project}` : a.name;
}

/** Whether `text` has every word of `query`, in any order. */
export function hasWords(text: string, query: string): boolean {
  const within = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => within.includes(word));
}

/** Those that have every word of `query` in their name, prompt or a `place`. */
export function shownAutomations(list: Automation[], query: string, place: (folder: Folder) => string): Automation[] {
  return list.filter((a) => {
    const places = targetsOf(a).map(place).join("\n");
    return hasWords(`${a.name}\n${a.prompt}\n${places}`, query);
  });
}

/** The list with what an event says of it; the turn events change nothing here. */
export function applyEvent(list: Automation[], event: AutomationEvent): Automation[] {
  if (event.kind === "removed") return list.filter((a) => !event.ids.includes(a.id));
  if (event.kind !== "changed") return list;
  const { automation } = event;
  const known = list.some((a) => a.id === automation.id);
  return known ? list.map((a) => (a.id === automation.id ? automation : a)) : [...list, automation];
}

/** The runs that ended, or never happened, between two states of an automation. */
export function endedRuns(before: Automation, after: Automation): AutomationRun[] {
  return after.runs.filter((run) => {
    if (run.status === "running") return false;
    const old = before.runs.find((r) => r.id === run.id);
    return !old || old.status === "running";
  });
}

/** What a toast says of an ended run, `null` when the automation doesn't want to hear of it. */
export function runNotice(run: AutomationRun, notify: Automation["notify"]): string | null {
  if (notify === "none") return null;
  if (run.status === "completed") return notify === "all" ? "Completed" : null;
  const word = run.status === "failed" ? "Failed" : run.status === "missed" ? "Missed" : null;
  return word && (run.detail ? `${word}: ${run.detail}` : word);
}

/** What deleting an automation takes with it: its running turn and the `threads` it made. */
export function deleteNotice(running: boolean, threads: number): string {
  if (threads === 0) return running ? "It stops." : "It won't run again.";
  const gone = threads === 1 ? "thread is deleted" : `${threads} threads are deleted`;
  return running ? `It stops, and its ${gone}.` : `Its ${gone}.`;
}

/** What the form edits. */
export interface AutomationForm extends Omit<AutomationInput, "cron" | "projectId" | "moreTargets" | "links"> {
  schedule: Schedule;
  /** Null until there is a project to pick. */
  projectId: string | null;
  moreTargets: AutomationTarget[];
  /** What a new one starts with. A saved one's are not the form's, so there are none. */
  links: string[];
}

type FormDefaults = Pick<AutomationForm, "timezone" | "projectId" | "worktreeId" | "model" | "effort" | "permission">;

export function newForm(defaults: FormDefaults): AutomationForm {
  return {
    name: "",
    prompt: "",
    paused: true,
    schedule: DEFAULT_SCHEDULE,
    reuseThread: false,
    branch: "current",
    threadId: null,
    moreTargets: [],
    notify: "all",
    links: [],
    ...defaults,
  };
}

/** What a template says of a form. */
export function templateFields({ name, cron }: AutomationTemplate) {
  return { name, schedule: fromCron(cron) };
}

/** Never Read only: that is Claude's plan mode, which is for plans rather than reports. */
export function templatePermission(template: AutomationTemplate, model: string): Permission {
  const needed = neededPermission(template, providerOf(model));
  return isBelow(needed, "edit") ? "edit" : needed;
}

/** A new automation's form filled with a template. Full access is left to the picker until it was allowed. */
export function templateForm(blank: AutomationForm, template: AutomationTemplate, fullAllowed: boolean): AutomationForm {
  const needed = templatePermission(template, blank.model);
  const permission = needed === "full" && !fullAllowed ? blank.permission : needed;
  return { ...blank, ...templateFields(template), prompt: template.prompt, permission };
}

/** A linked one's has the place of its own, which is what is saved, though it shows none. */
export function formOf(a: Automation): AutomationForm {
  const { name, prompt, paused, timezone, model, effort, permission, notify } = a;
  const { projectId, worktreeId, reuseThread, branch, threadId, moreTargets = [] } = a.own ?? a;
  const schedule = fromCron(a.cron);
  return { name, prompt, paused, schedule, timezone, projectId, worktreeId, reuseThread, branch, threadId, moreTargets, model, effort, permission, notify, links: [] };
}

/**
 * The form of a saved one with what is not typed in it as saved: its status, which changes apart
 * from the form, and the thread of a folder, which a run may have made since.
 */
export function asSaved(typed: AutomationForm, base: AutomationForm): AutomationForm {
  const form = { ...typed, paused: base.paused };
  if (!form.reuseThread) return form;
  const saved = targetsOf(base);
  const targets = targetsOf(form).map((t) => ({ ...t, threadId: t.threadId ?? saved.find((s) => sameFolder(s, t))?.threadId ?? null }));
  return { ...form, ...withTargets(targets) };
}

export function inputOf({ schedule, projectId, ...form }: AutomationForm & { projectId: string }): AutomationInput {
  return { ...form, projectId, cron: toCron(schedule) };
}

export type FormField = "name" | "prompt" | "schedule" | "folder" | "thread" | "model";

/** The field Rust's refusal is about, told by its words; `null` when it can't be told. */
export function errorField(message: string): FormField | null {
  const about: [FormField, RegExp][] = [
    ["schedule", /schedule|time zone|cron|five fields|never comes/i],
    ["name", /\bname\b/i],
    ["prompt", /prompt/i],
    ["thread", /thread/i],
    ["folder", /project|worktree|folder/i],
    ["model", /model|effort/i],
  ];
  return about.find(([, words]) => words.test(message))?.[0] ?? null;
}

const NAME_MAX = 60;

/** A name out of a prompt: its first line with words, without markdown's marks, cut at a word. */
export function nameFrom(prompt: string): string {
  const lines = prompt.split("\n").map((line) => line.replace(/^\s*(?:#+|[-*>]|\d+\.)\s+/, "").replace(/[\s\p{Cc}]+/gu, " ").trim());
  const line = [...(lines.find(Boolean) ?? "")];
  if (line.length <= NAME_MAX) return line.join("").replace(/[.:;,]+$/, "");
  const cut = line.slice(0, NAME_MAX - 1).join("");
  const word = cut.lastIndexOf(" ");
  return `${(word > 0 ? cut.slice(0, word) : cut).replace(/[.:;,]+$/, "")}…`;
}

/** The prompt as edited. The name a template gave goes once its start is another's. */
export function withPrompt(form: AutomationForm, prompt: string): Pick<AutomationForm, "name" | "prompt"> {
  return { prompt, name: nameFrom(prompt) === nameFrom(form.prompt) ? form.name : "" };
}
