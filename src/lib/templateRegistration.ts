// How the built-in templates become real automations. Pure, so it can be tested with `node --test`.
import { inputOf, newForm, templateForm, type AutomationForm } from "./automations.ts";
import type { GalleryMarks } from "./automationGallery";
import { TEMPLATES, type AutomationTemplate } from "./automationTemplates.ts";
import type { Automation, AutomationInput } from "./types";

type Defaults = Pick<AutomationForm, "timezone" | "model" | "effort" | "permission"> & { projectId: string };

/**
 * What Create would save once the template filled a new form, in the project's own folder. With the
 * permission it needs, Full access too: it is a draft, and marking it ready asks for that.
 */
export function templateInput(template: AutomationTemplate, { projectId, ...defaults }: Defaults): AutomationInput {
  const form = templateForm(newForm({ ...defaults, projectId, worktreeId: null }), template, true);
  return inputOf({ ...form, projectId });
}

/** Those still to register: a removed one was not wanted. */
export const unregistered = (registered: string[], removed: string[]) =>
  TEMPLATES.filter((t) => !registered.includes(t.id) && !removed.includes(t.id));

/**
 * The user's automation that Rust gave a template to instead of making one, as it has its prompt.
 * Rust answers nothing then.
 */
export function linkedTo(list: Automation[], template: string, prompt: string): Automation | null {
  const same = list.find((a) => !a.template && a.prompt.trim() === prompt.trim());
  return same ? { ...same, template } : null;
}

type Bookmarks = Pick<GalleryMarks, "bookmarkedAutomations" | "bookmarkedTemplates">;

/** The bookmarks once those of registered templates are their automations'; `null` when none is to move. */
export function movedBookmarks({ bookmarkedAutomations, bookmarkedTemplates }: Bookmarks, list: Automation[]): Bookmarks | null {
  const made = list.filter((a) => a.template !== undefined && bookmarkedTemplates.includes(a.template));
  if (made.length === 0) return null;
  return {
    bookmarkedAutomations: [...new Set([...bookmarkedAutomations, ...made.map((a) => a.id)])],
    bookmarkedTemplates: bookmarkedTemplates.filter((id) => !made.some((a) => a.template === id)),
  };
}

/** Does `work` for each in turn, whatever fails. Returns the first failure, else `null`. */
export async function eachOf<T>(items: T[], work: (item: T) => Promise<void>): Promise<unknown> {
  let failure: unknown = null;
  for (const item of items) {
    try {
      await work(item);
    } catch (e) {
      failure ??= e;
    }
  }
  return failure;
}

/** `task`, never twice at once: calls made while it runs make it run once more. */
export function coalesced(task: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;
  return () => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await task();
        } while (again);
      } finally {
        running = null;
      }
    })();
    return running;
  };
}
