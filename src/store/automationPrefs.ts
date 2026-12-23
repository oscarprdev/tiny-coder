import { create } from "zustand";
import { persist } from "zustand/middleware";
import { toggled, type GalleryMarks } from "../lib/automationGallery";

/** What the user bookmarked, automations and templates, and the templates they removed. */
interface AutomationPrefs extends GalleryMarks {
  toggleAutomation: (id: string) => void;
  toggleTemplate: (id: string) => void;
  /** They are built in, so removing one hides it. */
  removeTemplate: (id: string) => void;
  /** Brings back all of them, with the bookmarks they had. */
  restoreTemplates: () => void;
  /** Drops the bookmarks of automations that are gone. */
  forget: (ids: string[]) => void;
}

export const useAutomationPrefs = create<AutomationPrefs>()(
  persist(
    (set) => ({
      bookmarkedAutomations: [],
      bookmarkedTemplates: [],
      removedTemplates: [],
      toggleAutomation: (id) => set((s) => ({ bookmarkedAutomations: toggled(s.bookmarkedAutomations, id) })),
      toggleTemplate: (id) => set((s) => ({ bookmarkedTemplates: toggled(s.bookmarkedTemplates, id) })),
      removeTemplate: (id) => set((s) => ({ removedTemplates: [...s.removedTemplates.filter((other) => other !== id), id] })),
      restoreTemplates: () => set({ removedTemplates: [] }),
      forget: (ids) => set((s) => ({ bookmarkedAutomations: s.bookmarkedAutomations.filter((id) => !ids.includes(id)) })),
    }),
    { name: "tiny-coder:automations", version: 1 },
  ),
);
