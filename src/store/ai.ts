import { create } from "zustand";
import * as api from "../lib/commands";
import { sameJson } from "../lib/equal";
import { toAppError } from "../lib/ipc";
import { perProvider, PROVIDER_IDS, PROVIDERS } from "../lib/providers";
import type { LoginOutcome, ModelInfo, Provider, ProviderStatus } from "../lib/types";
import { reportError, useToasts } from "./toasts";
import { useUi } from "./ui";

/** A sign-in through the browser: still going on, or why the last one failed. */
type SignIn = { phase: "idle" } | { phase: "waiting" } | { phase: "failed"; message: string };

const IDLE: SignIn = { phase: "idle" };

/** What the user is told when a sign-in ends. Nothing about one they cancelled. */
const ENDED: Record<LoginOutcome, string | null> = {
  connected: "Connected",
  denied: "Authorization was denied.",
  expired: "The login expired.",
  cancelled: null,
};

/** What is known of a provider's CLI. */
export interface Connection {
  /** `null` until the first check finishes. */
  status: ProviderStatus | null;
  checking: boolean;
  signIn: SignIn;
}

interface AiState {
  models: ModelInfo[];
  providers: Record<Provider, Connection>;
  load: () => Promise<void>;
  /** Syncs the model list with the CLIs in the background. Rust throttles it, unless it is one provider's. */
  refreshModels: (provider?: Provider) => Promise<void>;
  /** Looks at a provider's CLI again. */
  refresh: (provider: Provider) => Promise<void>;
  /** Waits for the browser, also with Settings closed. How it ended is a toast unless the Providers page is open. */
  signIn: (provider: Provider) => Promise<void>;
  cancelSignIn: (provider: Provider) => void;
  signOut: (provider: Provider) => Promise<void>;
}

export const useAi = create<AiState>((set, get) => {
  const patch = (provider: Provider, change: Partial<Connection>) =>
    set(({ providers }) => ({ providers: { ...providers, [provider]: { ...providers[provider], ...change } } }));

  return {
    models: [],
    providers: perProvider(() => ({ status: null, checking: false, signIn: IDLE })),
    load: async () => {
      try {
        set({ models: await api.listModels() });
      } catch (e) {
        reportError(e);
      }
      void get().refreshModels();
      await Promise.all(PROVIDER_IDS.map((id) => get().refresh(id)));
    },
    refreshModels: async (provider) => {
      try {
        const models = await api.refreshModels(provider);
        // The same list keeps the same objects, so nothing renders for it.
        if (!sameJson(models, get().models)) set({ models });
      } catch (e) {
        reportError(e);
      }
    },
    refresh: async (provider) => {
      const { checking, status: before } = get().providers[provider];
      if (checking) return;
      patch(provider, { checking: true });
      try {
        const status = await api.providerStatus(provider);
        const { status: now, signIn } = get().providers[provider];
        // Signed in from elsewhere: how the last try here failed is over.
        const over = status.state === "connected" && signIn.phase === "failed";
        // Unless a sign-in or sign-out that ended meanwhile brought a newer one.
        if (now === before) patch(provider, { status, signIn: over ? IDLE : signIn });
      } catch (e) {
        reportError(e);
      } finally {
        patch(provider, { checking: false });
      }
    },
    signIn: async (provider) => {
      const waiting: SignIn = { phase: "waiting" };
      patch(provider, { signIn: waiting });
      const { connected, status, message } = await api.providerLogin(provider).then(
        ({ outcome, status }) => ({ connected: outcome === "connected", status, message: ENDED[outcome] }),
        (e) => ({ connected: false, status: get().providers[provider].status, message: toAppError(e).message }),
      );
      const { signIn } = get().providers[provider];
      // Cancelled or started again meanwhile: how this one ended no longer counts, unless it had
      // signed in just before Cancel.
      if (signIn !== waiting && !(connected && signIn === IDLE)) return;
      patch(provider, { status, signIn: connected || message === null ? IDLE : { phase: "failed", message } });
      if (message !== null && useUi.getState().settings !== "providers") {
        useToasts.getState().show(message, PROVIDERS[provider].name);
      }
      if (connected) void get().refreshModels(provider);
    },
    cancelSignIn: (provider) => {
      patch(provider, { signIn: IDLE });
      void api.providerCancelLogin(provider).catch(() => {});
    },
    signOut: async (provider) => {
      try {
        patch(provider, { status: await api.providerLogout(provider), signIn: IDLE });
      } catch (e) {
        reportError(e);
      }
    },
  };
});

/** "pro" → "Pro". */
export function planLabel(plan: string | null): string | null {
  return plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : null;
}
