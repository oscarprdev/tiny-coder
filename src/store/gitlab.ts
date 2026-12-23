import { create } from "zustand";
import * as api from "../lib/commands";
import { toAppError } from "../lib/ipc";
import type { GitlabMethod, GitlabStatus } from "../lib/types";

interface GitlabState {
  /** `null` until the first check ends, and after it failed. */
  status: GitlabStatus | null;
  checking: boolean;
  /** The way being tried. */
  connecting: GitlabMethod | null;
  disconnecting: boolean;
  /**
   * The answer of a connect with `glab` that wasn't ready: what it needs, and for which host.
   * Kept apart from `status`, which looking again (on coming back from the terminal) replaces.
   */
  notReady: GitlabStatus | null;
  /** Why the last thing done here failed. */
  error: string | null;
  load: () => Promise<void>;
  /** Without a token, connects with `glab`'s sign-in for the host. */
  connect: (host: string, token?: string) => Promise<void>;
  disconnect: () => Promise<void>;
}

export const useGitlab = create<GitlabState>((set, get) => {
  /** Counts what may change the status, so an older answer never replaces a newer one. */
  let latest = 0;

  return {
    status: null,
    checking: false,
    connecting: null,
    disconnecting: false,
    notReady: null,
    error: null,

    load: async () => {
      const { checking, connecting, disconnecting } = get();
      if (checking || connecting || disconnecting) return;
      const mine = ++latest;
      set({ checking: true });
      try {
        const status = await api.gitlabStatus();
        // An error from a check that failed goes with it; one of a connect stays.
        if (latest === mine) set((s) => ({ status, checking: false, error: s.status ? s.error : null }));
      } catch (e) {
        if (latest === mine) set({ status: null, checking: false, error: toAppError(e).message });
      }
    },

    connect: async (host, token) => {
      if (get().connecting) return;
      const mine = ++latest;
      set({ connecting: token ? "token" : "glab", checking: false, notReady: null, error: null });
      try {
        const answer = await api.gitlabConnect(host, token);
        if (latest !== mine) return;
        set(answer.state === "connected" ? { status: answer, connecting: null } : { notReady: answer, connecting: null });
      } catch (e) {
        if (latest === mine) set({ connecting: null, error: toAppError(e).message });
      }
    },

    disconnect: async () => {
      const mine = ++latest;
      set({ disconnecting: true, checking: false, notReady: null, error: null });
      try {
        const status = await api.gitlabDisconnect();
        if (latest === mine) set({ status, disconnecting: false });
      } catch (e) {
        if (latest === mine) set({ disconnecting: false, error: toAppError(e).message });
      }
    },
  };
});
