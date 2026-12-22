import { create } from "zustand";
import * as api from "../lib/commands";
import type { PlanUsage } from "../lib/types";

/** A value younger than this is not asked for again. */
const FRESH_MS = 60_000;

interface PlanUsageState {
  /** The last value read; kept while the next one loads. */
  usage: PlanUsage | null;
  loading: boolean;
  /** The last load gave nothing. */
  failed: boolean;
  loadedAt: number;
  /** Asks Claude Code, unless it is being asked or the value is recent. */
  load: () => Promise<void>;
}

export const usePlanUsage = create<PlanUsageState>((set, get) => ({
  usage: null,
  loading: false,
  failed: false,
  loadedAt: 0,
  load: async () => {
    const { loading, loadedAt } = get();
    if (loading || Date.now() - loadedAt < FRESH_MS) return;
    set({ loading: true, failed: false });
    // The popover and the page say it failed, so no toast.
    const usage = await api.getPlanUsage().catch(() => null);
    set(usage ? { usage, loading: false, loadedAt: Date.now() } : { loading: false, failed: true });
  },
}));
