import { create } from "zustand";
import * as api from "../lib/commands";
import type { ClaudeStatus, ModelInfo } from "../lib/types";
import { reportError } from "./toasts";

interface AiState {
  models: ModelInfo[];
  /** `null` until the first check finishes. */
  status: ClaudeStatus | null;
  checking: boolean;
  load: () => Promise<void>;
  /** Looks at the local Claude Code again. */
  refresh: () => Promise<void>;
}

export const useAi = create<AiState>((set, get) => ({
  models: [],
  status: null,
  checking: false,
  load: async () => {
    try {
      set({ models: await api.listModels() });
    } catch (e) {
      reportError(e);
    }
    await get().refresh();
  },
  refresh: async () => {
    if (get().checking) return;
    set({ checking: true });
    try {
      set({ status: await api.getClaudeStatus() });
    } catch (e) {
      reportError(e);
    } finally {
      set({ checking: false });
    }
  },
}));

/** "pro" → "Pro". */
export function planLabel(plan: string | null): string | null {
  return plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : null;
}
