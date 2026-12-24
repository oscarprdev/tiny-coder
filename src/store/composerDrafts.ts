import { create } from "zustand";
import type { AttachmentInfo } from "../lib/types";

/** The message typed and the files attached in each thread's composer and not sent yet. Kept in memory, per thread. */
interface ComposerDraftsState {
  text: Record<string, string>;
  set: (threadId: string, text: string) => void;
  attachments: Record<string, AttachmentInfo[]>;
  setAttachments: (threadId: string, change: (list: AttachmentInfo[]) => AttachmentInfo[]) => void;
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
  attachments: {},
  setAttachments: (threadId, change) =>
    set((s) => ({ attachments: { ...s.attachments, [threadId]: change(s.attachments[threadId] ?? []) } })),
}));

/** The key a composer without a thread (a project with none open) types under. */
export const NO_THREAD = "";
