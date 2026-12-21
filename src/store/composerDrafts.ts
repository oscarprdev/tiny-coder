import { create } from "zustand";

/** The message typed in each thread's composer and not sent yet. Kept in memory, per thread. */
interface ComposerDraftsState {
  text: Record<string, string>;
  set: (threadId: string, text: string) => void;
}

export const useComposerDrafts = create<ComposerDraftsState>((set) => ({
  text: {},
  set: (threadId, text) =>
    set((s) => {
      if (!text) {
        const { [threadId]: _gone, ...rest } = s.text;
        return { text: rest };
      }
      return { text: { ...s.text, [threadId]: text } };
    }),
}));

/** The key a composer without a thread (a project with none open) types under. */
export const NO_THREAD = "";
