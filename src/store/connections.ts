import { create } from "zustand";
import * as api from "../lib/commands";
import { toAppError } from "../lib/ipc";
import type { ConnectionMethod, ConnectionStatus, DeviceFlowInfo, Forge, SignInResult } from "../lib/types";
import { reportError } from "./toasts";

export interface Connection {
  /** `null` until the first check ends, and after it failed. */
  status: ConnectionStatus | null;
  checking: boolean;
  /** The way being tried. */
  connecting: ConnectionMethod | null;
  /** The code of the browser sign-in being waited for. */
  code: DeviceFlowInfo | null;
  disconnecting: boolean;
  /**
   * The answer of a connect with the CLI that wasn't ready: what it needs, and for which host.
   * Kept apart from `status`, which looking again (on coming back from the terminal) replaces.
   */
  notReady: ConnectionStatus | null;
  /** Why the last thing done here failed. */
  error: string | null;
  load: () => Promise<void>;
  /** These three say whether the attempt connected. */
  connectToken: (host: string, token: string) => Promise<boolean>;
  connectCli: (host: string) => Promise<boolean>;
  signIn: (host: string) => Promise<boolean>;
  cancelSignIn: () => void;
  disconnect: () => Promise<void>;
}

const FAILED_SIGN_IN: Partial<Record<SignInResult["outcome"], string>> = {
  denied: "Authorization was denied.",
  expired: "The code expired.",
};

const connectionStore = (forge: Forge) =>
  create<Connection>((set, get) => {
    /** Counts what may change the status, so an older answer never replaces a newer one. */
    let latest = 0;

    const connect = async (method: ConnectionMethod, ask: () => Promise<ConnectionStatus>) => {
      if (get().connecting || get().disconnecting) return false;
      const mine = ++latest;
      set({ connecting: method, checking: false, notReady: null, error: null });
      try {
        const answer = await ask();
        if (latest !== mine) return false;
        const connected = answer.state === "connected";
        set(connected ? { status: answer, connecting: null } : { notReady: answer, connecting: null });
        return connected;
      } catch (e) {
        if (latest === mine) set({ connecting: null, error: toAppError(e).message });
        return false;
      }
    };

    return {
      status: null,
      checking: false,
      connecting: null,
      code: null,
      disconnecting: false,
      notReady: null,
      error: null,

      load: async () => {
        const { checking, connecting, disconnecting } = get();
        if (checking || connecting || disconnecting) return;
        const mine = ++latest;
        set({ checking: true });
        try {
          const status = await api.connectorStatus(forge);
          // An error from a check that failed goes with it; one of a connect stays.
          if (latest === mine) set((s) => ({ status, checking: false, error: s.status ? s.error : null }));
        } catch (e) {
          if (latest === mine) set({ status: null, checking: false, error: toAppError(e).message });
        }
      },

      connectToken: (host, token) => connect("token", () => api.connectorConnectToken(forge, host, token)),

      connectCli: (host) => connect("cli", () => api.connectorConnectCli(forge, host)),

      signIn: async (host) => {
        if (get().connecting || get().disconnecting) return false;
        const mine = ++latest;
        set({ connecting: "browser", code: null, checking: false, notReady: null, error: null });
        try {
          const code = await api.connectorSignInStart(forge, host);
          if (latest !== mine) {
            // Cancelled while the code was on its way.
            if (get().connecting !== "browser") await api.connectorSignInCancel(forge);
            return false;
          }
          set({ code });
          const { outcome, status } = await api.connectorSignInWait(forge);
          if (latest !== mine) return false;
          set({
            connecting: null,
            code: null,
            ...(status ? { status } : { error: FAILED_SIGN_IN[outcome] ?? null }),
          });
          return status?.state === "connected";
        } catch (e) {
          if (latest === mine) set({ connecting: null, code: null, error: toAppError(e).message });
          return false;
        }
      },

      cancelSignIn: () => {
        if (get().connecting !== "browser") return;
        latest++;
        set({ connecting: null, code: null });
        api
          .connectorSignInCancel(forge)
          .then(() => {
            // Rust may have been saving it already, which a check started before this can't tell.
            set({ checking: false });
            return get().load();
          })
          .catch(reportError);
      },

      disconnect: async () => {
        if (get().connecting) return;
        const mine = ++latest;
        set({ disconnecting: true, checking: false, notReady: null, error: null });
        try {
          const status = await api.connectorDisconnect(forge);
          if (latest === mine) set({ status, disconnecting: false });
        } catch (e) {
          if (latest === mine) set({ disconnecting: false, error: toAppError(e).message });
        }
      },
    };
  });

export const useGithub = connectionStore("github");
export const useGitlab = connectionStore("gitlab");

export const CONNECTIONS: Record<Forge, typeof useGithub> = { github: useGithub, gitlab: useGitlab };
