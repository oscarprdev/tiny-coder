import { create } from "zustand";
import * as api from "../lib/commands";
import { toAppError } from "../lib/ipc";
import type { McpServer } from "../lib/types";
import { reportError } from "./toasts";

interface McpState {
  /** Null until read. In the order the app lists them, the user's own last. */
  servers: McpServer[] | null;
  /** The last read failed. */
  failed: boolean;
  /** The user already gave the OAuth client that Google's sign-in needs. */
  googleClient: boolean;
  /** The ids of those being asked whether they still take their key. */
  checking: string[];
  /** The one whose sign-in goes on in the browser. */
  waiting: string | null;
  /** Reads which are connected, as last known. */
  load: () => Promise<void>;
  /** Asks a server, or every connected one, whether it still takes its key. */
  check: (id: string) => Promise<void>;
  checkAll: () => Promise<void>;
  /** These two reject with why it was refused. */
  connectKey: (id: string, key: string) => Promise<void>;
  add: (title: string, url: string, key: string) => Promise<void>;
  /** Whether it connected; false when it was cancelled. Rejects with why it couldn't. */
  connectGoogle: (id: string, client: { id: string; secret: string } | null) => Promise<boolean>;
  cancelGoogle: () => void;
  remove: (id: string) => Promise<void>;
}

const FAILED_SIGN_IN = {
  denied: "Authorization was denied.",
  expired: "The sign-in took too long. Try again.",
};

export const useMcp = create<McpState>((set, get) => {
  /** Counts the changes made here, so a read or a check from before one never undoes it. */
  let changes = 0;
  /** Counts the browser sign-ins, so one that was cancelled says nothing. */
  let attempt = 0;

  const put = (server: McpServer) =>
    set(({ servers }) => ({ servers: servers?.map((it) => (it.id === server.id ? server : it)) ?? null }));

  return {
    servers: null,
    failed: false,
    googleClient: false,
    checking: [],
    waiting: null,

    load: async () => {
      const mine = changes;
      try {
        const { servers, googleClient } = await api.mcpServers();
        if (changes === mine) set({ servers, googleClient, failed: false });
      } catch {
        set((s) => ({ failed: s.servers === null }));
      }
    },

    check: async (id) => {
      if (get().checking.includes(id)) return;
      const mine = changes;
      set((s) => ({ checking: [...s.checking, id] }));
      try {
        const server = await api.mcpCheck(id);
        if (changes === mine) put(server);
      } catch (e) {
        reportError(e);
      } finally {
        set((s) => ({ checking: s.checking.filter((it) => it !== id) }));
      }
    },

    checkAll: async () => {
      const connected = (get().servers ?? []).filter((it) => it.state !== "disconnected");
      await Promise.all(connected.map((it) => get().check(it.id)));
    },

    connectKey: async (id, key) => {
      const server = await api.mcpConnectKey(id, key);
      changes++;
      put(server);
    },

    add: async (title, url, key) => {
      const server = await api.mcpAdd(title, url, key);
      changes++;
      set(({ servers }) => ({ servers: servers && [...servers, server] }));
    },

    connectGoogle: async (id, client) => {
      const mine = ++attempt;
      set({ waiting: id });
      try {
        const { outcome, server } = await api.mcpConnectGoogle(id, client);
        if (attempt !== mine) return false;
        if (outcome === "denied" || outcome === "expired") {
          throw { kind: "network", message: FAILED_SIGN_IN[outcome] };
        }
        if (outcome !== "connected") return false;
        changes++;
        put(server);
        set({ googleClient: true });
        return true;
      } catch (e) {
        if (attempt !== mine) return false;
        throw toAppError(e);
      } finally {
        if (attempt === mine) set({ waiting: null });
      }
    },

    cancelGoogle: () => {
      if (get().waiting === null) return;
      attempt++;
      changes++;
      set({ waiting: null });
      // Rust may have been saving it already.
      api
        .mcpCancelGoogle()
        .then(() => get().load())
        .catch(reportError);
    },

    remove: async (id) => {
      try {
        await api.mcpRemove(id);
        changes++;
        await get().load();
      } catch (e) {
        reportError(e);
      }
    },
  };
});
