// What the Automations view reads off an automation. Pure, so it can be tested with `node --test`.
import { DEFAULT_SCHEDULE, fromCron, toCron, type Schedule } from "./schedule.ts";
import type { Automation, AutomationEvent, AutomationInput, AutomationRun } from "./types";

export type AutomationState = "running" | "paused" | "failed" | "scheduled";
export type AutomationFilter = "all" | "active" | "paused" | "failed";

export const runningRun = (a: Automation) => a.runs.find((r) => r.status === "running") ?? null;

/** The newest run that went to an end: not one that is going, nor one that never happened. */
export const lastFinished = (a: Automation) =>
  a.runs.find((r) => r.status === "completed" || r.status === "failed" || r.status === "stopped") ?? null;

export function automationState(a: Automation): AutomationState {
  if (runningRun(a)) return "running";
  if (a.paused) return "paused";
  return lastFinished(a)?.status === "failed" ? "failed" : "scheduled";
}

/** Whether `text` has every word of `query`, in any order. */
export function hasWords(text: string, query: string): boolean {
  const within = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => within.includes(word));
}

/** Those of a filter that have every word of `query` in their name, prompt or `place`. */
export function shownAutomations(
  list: Automation[],
  filter: AutomationFilter,
  query: string,
  place: (a: Automation) => string,
): Automation[] {
  return list.filter((a) => {
    if (filter === "active" && a.paused) return false;
    if (filter === "paused" && !a.paused) return false;
    if (filter === "failed" && lastFinished(a)?.status !== "failed") return false;
    return hasWords(`${a.name}\n${a.prompt}\n${place(a)}`, query);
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

/** What the form edits. */
export interface AutomationForm extends Omit<AutomationInput, "cron" | "projectId"> {
  schedule: Schedule;
  /** Null until there is a project to pick. */
  projectId: string | null;
}

type FormDefaults = Pick<AutomationForm, "timezone" | "projectId" | "worktreeId" | "model" | "effort" | "permission">;

export function newForm(defaults: FormDefaults): AutomationForm {
  return { name: "", prompt: "", schedule: DEFAULT_SCHEDULE, reuseThread: false, threadId: null, notify: "all", ...defaults };
}

export function formOf(a: Automation): AutomationForm {
  const { name, prompt, timezone, projectId, worktreeId, reuseThread, threadId, model, effort, permission, notify } = a;
  const schedule = fromCron(a.cron);
  return { name, prompt, schedule, timezone, projectId, worktreeId, reuseThread, threadId, model, effort, permission, notify };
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
