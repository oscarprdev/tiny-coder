import { create } from "zustand";
import * as api from "../lib/commands";
import { sameJson } from "../lib/equal";
import type { ClaudeStatus, GrokStatus, ModelInfo } from "../lib/types";
import { reportError } from "./toasts";

interface AiState {
  models: ModelInfo[];
  /** `null` until the first check finishes. */
  status: ClaudeStatus | null;
  checking: boolean;
  grokStatus: GrokStatus | null;
  grokChecking: boolean;
  load: () => Promise<void>;
  /** Syncs the model list with the CLI in the background; Rust throttles it. */
  refreshModels: () => Promise<void>;
  /** Looks at the local Claude Code again. */
  refresh: () => Promise<void>;
  /** Looks at the local Grok CLI again. */
  refreshGrok: () => Promise<void>;
  setGrokStatus: (status: GrokStatus) => void;
}

export const useAi = create<AiState>((set, get) => ({
  models: [],
  status: null,
  checking: false,
  grokStatus: null,
  grokChecking: false,
  load: async () => {
    try {
      set({ models: await api.listModels() });
    } catch (e) {
      reportError(e);
    }
    void get().refreshModels();
    await Promise.all([get().refresh(), get().refreshGrok()]);
  },
  refreshModels: async () => {
    try {
      const models = await api.refreshModels();
      // The same list keeps the same objects, so nothing renders for it.
      if (!sameJson(models, get().models)) set({ models });
    } catch (e) {
      reportError(e);
    }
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
  refreshGrok: async () => {
    if (get().grokChecking) return;
    set({ grokChecking: true });
    try {
      set({ grokStatus: await api.getGrokStatus() });
    } catch (e) {
      reportError(e);
    } finally {
      set({ grokChecking: false });
    }
  },
  setGrokStatus: (grokStatus) => set({ grokStatus }),
}));

/** "pro" → "Pro". */
export function planLabel(plan: string | null): string | null {
  return plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : null;
}
