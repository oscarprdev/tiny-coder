import { create } from "zustand";
import * as api from "../lib/commands";
import type { LinkInfo } from "../lib/types";

interface LinksState {
  /** What each hovered link turned out to be. A link that failed is simply absent, so a later hover retries. */
  info: Record<string, LinkInfo>;
  load: (url: string) => Promise<void>;
}

const inFlight = new Set<string>();

export const useLinks = create<LinksState>((set, get) => ({
  info: {},
  load: async (url) => {
    if (url in get().info || inFlight.has(url)) return;
    inFlight.add(url);
    try {
      const info = await api.linkInfo(url);
      if (info) set((s) => ({ info: { ...s.info, [url]: info } }));
    } catch {
      // Private, offline or rate limited: the card keeps what the URL says.
    } finally {
      inFlight.delete(url);
    }
  },
}));
