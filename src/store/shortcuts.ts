import { create } from "zustand";
import { persist } from "zustand/middleware";
import { type CommandId, type Overrides, effectiveCombo, formatCombo, validateCombo } from "../lib/shortcuts";

interface ShortcutsState {
  /** Only what differs from the defaults, so a changed default still reaches users who never edited it. */
  overrides: Overrides;
  /** Saves a combo; returns why it was refused, or `null` when saved. */
  set: (id: CommandId, combo: string) => string | null;
  reset: (id: CommandId) => void;
  resetAll: () => void;
}

export const useShortcuts = create<ShortcutsState>()(
  persist(
    (set, get) => ({
      overrides: {},
      set: (id, combo) => {
        const error = validateCombo(id, combo, get().overrides);
        if (error) return error;
        set((s) => ({ overrides: { ...s.overrides, [id]: combo } }));
        return null;
      },
      reset: (id) =>
        set((s) => {
          const { [id]: _removed, ...rest } = s.overrides;
          return { overrides: rest };
        }),
      resetAll: () => set({ overrides: {} }),
    }),
    { name: "tiny-coder:shortcuts", version: 1 },
  ),
);

/** A command's combo as the tooltips show it, e.g. `⌘B`. Follows rebinding. */
export function useShortcutLabel(id: CommandId): string {
  return useShortcuts((s) => formatCombo(effectiveCombo(id, s.overrides)));
}
