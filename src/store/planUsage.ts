import { create } from "zustand";
import * as api from "../lib/commands";
import { perProvider } from "../lib/providers";
import type { PlanUsage, Provider } from "../lib/types";

/** A value younger than this is not asked for again. */
const FRESH_MS = 60_000;

/** What is known of a provider's limits. */
interface PlanRead {
  /** The last value read; kept while the next one loads. */
  usage: PlanUsage | null;
  loading: boolean;
  /** The last load gave nothing. */
  failed: boolean;
  loadedAt: number;
}

interface PlanUsageState {
  plans: Record<Provider, PlanRead>;
  /** Asks the provider's CLI, unless it is being asked or the value is recent. */
  load: (provider: Provider) => Promise<void>;
}

export const usePlanUsage = create<PlanUsageState>((set, get) => {
  const patch = (provider: Provider, change: Partial<PlanRead>) =>
    set(({ plans }) => ({ plans: { ...plans, [provider]: { ...plans[provider], ...change } } }));

  return {
    plans: perProvider(() => ({ usage: null, loading: false, failed: false, loadedAt: 0 })),
    load: async (provider) => {
      const { loading, loadedAt } = get().plans[provider];
      if (loading || Date.now() - loadedAt < FRESH_MS) return;
      patch(provider, { loading: true, failed: false });
      // The popover and the page say it failed, so no toast.
      const usage = await api.getPlanUsage(provider).catch(() => null);
      patch(provider, usage ? { usage, loading: false, loadedAt: Date.now() } : { loading: false, failed: true });
    },
  };
});
