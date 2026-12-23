import { create } from "zustand";

/**
 * The sub-agent whose window is open over the chat, by step id. Shared by the cards above the
 * composer and those in finished turns; live and saved steps share ids, so it survives the turn.
 */
interface AgentWindowState {
  openId: string | null;
  open: (id: string) => void;
  toggle: (id: string) => void;
  close: () => void;
}

export const useAgentWindow = create<AgentWindowState>((set) => ({
  openId: null,
  open: (id) => set({ openId: id }),
  toggle: (id) => set((s) => ({ openId: s.openId === id ? null : id })),
  close: () => set({ openId: null }),
}));
