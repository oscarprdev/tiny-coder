import { create } from "zustand";

/** What opened the preview: a skill card in the history, or a skill chip in the composer's text. */
export type PreviewSource = "card" | "chip";

/** The skill whose content is showing above the composer. */
interface SkillPreviewState {
  /** `model` tells whose skill it is. */
  open: { name: string; model: string; from: PreviewSource } | null;
  /** Opens it, or closes it when the same card or chip name is already showing. */
  toggle: (name: string, model: string, from: PreviewSource) => void;
  close: () => void;
}

export const useSkillPreview = create<SkillPreviewState>((set) => ({
  open: null,
  toggle: (name, model, from) =>
    set(({ open }) => ({
      open: open?.name === name && open.model === model && open.from === from ? null : { name, model, from },
    })),
  close: () => set({ open: null }),
}));
