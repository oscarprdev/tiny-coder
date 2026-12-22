import { create } from "zustand";

/** What opened the preview: a skill card in the history, or a skill chip in the composer's text. */
export type PreviewSource = "card" | "chip";

/** The skill whose content is showing above the composer. */
interface SkillPreviewState {
  open: { name: string; from: PreviewSource } | null;
  /** Opens it, or closes it when the same card or chip name is already showing. */
  toggle: (name: string, from: PreviewSource) => void;
  close: () => void;
}

export const useSkillPreview = create<SkillPreviewState>((set) => ({
  open: null,
  toggle: (name, from) =>
    set((s) => ({ open: s.open?.name === name && s.open.from === from ? null : { name, from } })),
  close: () => set({ open: null }),
}));
