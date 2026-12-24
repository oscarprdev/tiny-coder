import { createContext, useCallback, useMemo, useState } from "react";
import { create } from "zustand";

/** What opened the preview: a skill card in the history, or a skill chip in the composer's text. */
export type PreviewSource = "card" | "chip";

interface Preview {
  name: string;
  /** Tells whose skill it is. */
  model: string;
  from: PreviewSource;
}

/** The skill whose content is showing by a composer. */
export interface SkillPreviewState {
  open: Preview | null;
  /** Opens it, or closes it when the same card or chip name is already showing. */
  toggle: (name: string, model: string, from: PreviewSource) => void;
  close: () => void;
}

const toggled = (open: Preview | null, next: Preview) =>
  open?.name === next.name && open.model === next.model && open.from === next.from ? null : next;

/** The chat's, which the cards of its history open too. */
export const useSkillPreview = create<SkillPreviewState>((set) => ({
  open: null,
  toggle: (name, model, from) => set(({ open }) => ({ open: toggled(open, { name, model, from }) })),
  close: () => set({ open: null }),
}));

/** One composer's own, so what opens in it shows nowhere else. */
export function useLocalSkillPreview(): SkillPreviewState {
  const [open, setOpen] = useState<Preview | null>(null);
  const toggle = useCallback<SkillPreviewState["toggle"]>(
    (name, model, from) => setOpen((was) => toggled(was, { name, model, from })),
    [],
  );
  const close = useCallback(() => setOpen(null), []);
  return useMemo(() => ({ open, toggle, close }), [open, toggle, close]);
}

/** A scoped chat's own, as two chats can show at once; without one, the thread's above. */
export const ChatPreview = createContext<SkillPreviewState | null>(null);
