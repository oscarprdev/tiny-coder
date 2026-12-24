import { create } from "zustand";
import { persist } from "zustand/middleware";

/** The templates the user removed. */
interface AutomationPrefs {
  removedTemplates: string[];
  /** They are built in, so removing one hides it. */
  removeTemplate: (id: string) => void;
  restoreTemplates: () => void;
}

export const useAutomationPrefs = create<AutomationPrefs>()(
  persist(
    (set) => ({
      removedTemplates: [],
      removeTemplate: (id) => set((s) => ({ removedTemplates: [...s.removedTemplates.filter((other) => other !== id), id] })),
      restoreTemplates: () => set({ removedTemplates: [] }),
    }),
    // Only this is written back: what an earlier build also kept here is dropped.
    { name: "tiny-coder:automations", version: 1, partialize: ({ removedTemplates }) => ({ removedTemplates }) },
  ),
);
