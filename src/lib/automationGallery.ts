// What the gallery of the Automations view shows. Pure, so it can be tested with `node --test`.
import { hasWords, shownAutomations, targetsOf, type Folder } from "./automations.ts";
import { TEMPLATES, type AutomationTemplate } from "./automationTemplates.ts";
import type { Automation } from "./types";

export const PAGE_SIZE = 6;

export type GalleryFilter = "all" | "ready" | "draft" | "bookmarked" | "templates";

/** What is picked in the gallery's bar, all of which combine. */
export interface GalleryView {
  filter: GalleryFilter;
  /** Null is all projects. */
  projectId: string | null;
  query: string;
}

export type GalleryItem = { kind: "automation"; automation: Automation } | { kind: "template"; template: AutomationTemplate };

/** What the user marked. Ids of what is gone may be among them, and are passed over. */
export interface GalleryMarks {
  bookmarkedAutomations: string[];
  bookmarkedTemplates: string[];
  removedTemplates: string[];
}

/** `ids` with `id` in it, or without it when it was. */
export const toggled = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]);

const kept = ({ removedTemplates }: Pick<GalleryMarks, "removedTemplates">, registered: string[] = []) =>
  TEMPLATES.filter((t) => !removedTemplates.includes(t.id) && !registered.includes(t.id));

export const removedCount = (marks: Pick<GalleryMarks, "removedTemplates">) => TEMPLATES.length - kept(marks).length;

/**
 * The templates with a card: not removed, nor `registered`, as those are automations now, or were.
 * None until that is read.
 */
export const templatesLeft = (marks: Pick<GalleryMarks, "removedTemplates">, registered: string[] | null) =>
  registered ? kept(marks, registered) : [];

/** The projects there is something to filter by, none when there are fewer than two. */
export function galleryProjects<T extends { id: string }>(list: Automation[], projects: T[]): T[] {
  const used = new Set(list.flatMap((a) => targetsOf(a).map((t) => t.projectId)));
  const known = projects.filter((p) => used.has(p.id));
  return known.length < 2 ? [] : known;
}

/** What was picked, or all of it where that is not there to pick any more. */
export function galleryView(filter: GalleryFilter, projectId: string | null, hasTemplates: boolean, projects: { id: string }[]) {
  return {
    filter: filter === "templates" && !hasTemplates ? "all" : filter,
    projectId: projects.some((p) => p.id === projectId) ? projectId : null,
  };
}

/** Ready first, the soonest to run first, then the drafts, the newest first. */
function byStatus(a: Automation, b: Automation): number {
  if (a.paused !== b.paused) return a.paused ? 1 : -1;
  if (a.paused) return b.createdAt - a.createdAt;
  return (a.nextRunAt ?? Number.MAX_SAFE_INTEGER) - (b.nextRunAt ?? Number.MAX_SAFE_INTEGER);
}

function inFilter(a: Automation, filter: GalleryFilter, bookmarked: string[]): boolean {
  if (filter === "ready") return !a.paused;
  if (filter === "draft") return a.paused;
  if (filter === "bookmarked") return bookmarked.includes(a.id);
  return filter === "all";
}

/**
 * The automations, then the templates. A template has no project nor status, so All lists them only
 * for a search.
 */
export function galleryItems(
  { filter, projectId, query }: GalleryView,
  list: Automation[],
  marks: GalleryMarks,
  registered: string[] | null,
  place: (folder: Folder) => string,
): GalleryItem[] {
  const automations = shownAutomations([...list].sort(byStatus), "all", query, place).filter(
    (a) => inFilter(a, filter, marks.bookmarkedAutomations) && (projectId === null || targetsOf(a).some((t) => t.projectId === projectId)),
  );
  const listsTemplates = filter === "templates" || filter === "bookmarked" || (filter === "all" && query.trim() !== "");
  const templates =
    projectId !== null || !listsTemplates
      ? []
      : templatesLeft(marks, registered).filter(
          (t) =>
            (filter !== "bookmarked" || marks.bookmarkedTemplates.includes(t.id)) &&
            hasWords(`${t.name}\n${t.description}\n${t.prompt}`, query),
        );
  return [
    ...automations.map((automation) => ({ kind: "automation" as const, automation })),
    ...templates.map((template) => ({ kind: "template" as const, template })),
  ];
}

/** The items of a page, counted from 0. One past the end is the last. */
export function pageOf<T>(items: T[], page: number) {
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const at = Math.min(page, pages - 1);
  return { shown: items.slice(at * PAGE_SIZE, (at + 1) * PAGE_SIZE), page: at, pages };
}
