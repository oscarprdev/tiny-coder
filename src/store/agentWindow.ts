import { create } from "zustand";

/**
 * The sub-agent open in the island over the composer, by step id. Shared by the island and the cards
 * of finished turns; live and saved steps share ids, so it survives the turn.
 */
interface AgentWindowState {
  openId: string | null;
  open: (id: string) => void;
  close: () => void;
  /** What a sub-agent's card does: opens it, or closes it when it is the open one. */
  toggle: (id: string) => void;
}

export const useAgentWindow = create<AgentWindowState>((set) => ({
  openId: null,
  open: (id) => set({ openId: id }),
  close: () => set({ openId: null }),
  toggle: (id) => set((s) => ({ openId: s.openId === id ? null : id })),
}));
