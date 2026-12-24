import { create } from "zustand";
import { morph } from "../lib/morph";

/**
 * The sub-agent whose window is open over the chat, by step id. Shared by the island above the
 * composer and the cards of finished turns; live and saved steps share ids, so it survives the turn.
 */
interface AgentWindowState {
  openId: string | null;
  open: (id: string) => void;
  close: () => void;
}

export const useAgentWindow = create<AgentWindowState>((set) => ({
  openId: null,
  open: (id) => set({ openId: id }),
  close: () => set({ openId: null }),
}));

/**
 * What a sub-agent's card does: opens its window, growing out of `card`, or closes it when it is
 * the open one. A window already open only changes what it shows. `alongside` updates with it.
 */
export function openAgentFrom(card: HTMLElement | null, id: string, alongside?: () => void) {
  const { openId, open, close } = useAgentWindow.getState();
  const update = () => {
    if (openId === id) close();
    else open(id);
    alongside?.();
  };
  if (openId) return update();
  morph(card, () => document.querySelector<HTMLElement>(".agent-window:not(.is-leaving)"), update);
}
