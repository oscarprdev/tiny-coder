// What the gallery of the Automations view shows. Pure, so it can be tested with `node --test`.
import { hasWords } from "./automations.ts";
import { TEMPLATES, type AutomationTemplate } from "./automationTemplates.ts";
import type { Automation, AutomationCategory } from "./types";

export type GalleryTab = "bookmarked" | AutomationCategory;

/** What the user marked. Ids of what is gone may be among them, and are passed over. */
export interface GalleryMarks {
  bookmarkedAutomations: string[];
  bookmarkedTemplates: string[];
  removedTemplates: string[];
}

/** `ids` with `id` in it, or without it when it was. */
export const toggled = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]);

/** The templates that are not removed, nor `registered`: those are automations now, or were. */
const kept = ({ removedTemplates }: Pick<GalleryMarks, "removedTemplates">, registered: string[] = []) =>
  TEMPLATES.filter((t) => !removedTemplates.includes(t.id) && !registered.includes(t.id));

export const removedCount = (marks: Pick<GalleryMarks, "removedTemplates">) => TEMPLATES.length - kept(marks).length;

export function templatesOf(tab: GalleryTab, marks: GalleryMarks, registered?: string[]): AutomationTemplate[] {
  const shown = kept(marks, registered);
  if (tab === "bookmarked") return shown.filter((t) => marks.bookmarkedTemplates.includes(t.id));
  return shown.filter((t) => (tab === "featured" ? t.featured : t.category === tab));
}

/** The user's own automations of a tab, which come before its templates. */
export const automationsOf = (tab: GalleryTab, list: Automation[], marks: Pick<GalleryMarks, "bookmarkedAutomations">) =>
  list.filter((a) => (tab === "bookmarked" ? marks.bookmarkedAutomations.includes(a.id) : a.category === tab));

/** Those with every word of `query`, whatever their category. */
export const searchTemplates = (query: string, marks: GalleryMarks, registered?: string[]) =>
  kept(marks, registered).filter((t) => hasWords(`${t.name}\n${t.description}\n${t.prompt}\n${t.category}`, query));

/** The tab the app starts on: the bookmarks once there is one. The automations are not read yet by then. */
export const startTab = (marks: GalleryMarks): GalleryTab =>
  marks.bookmarkedAutomations.length > 0 || templatesOf("bookmarked", marks).length > 0 ? "bookmarked" : "featured";
