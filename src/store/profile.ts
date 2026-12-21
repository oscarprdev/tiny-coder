import { create } from "zustand";
import * as api from "../lib/commands";
import type { Profile } from "../lib/types";
import { reportError } from "./toasts";

interface ProfileState {
  profile: Profile | null;
  load: () => Promise<void>;
  set: (profile: Profile) => void;
}

export const useProfile = create<ProfileState>((set) => ({
  profile: null,
  load: async () => {
    try {
      set({ profile: await api.getProfile() });
    } catch (e) {
      reportError(e);
    }
  },
  set: (profile) => set({ profile }),
}));

/** First letters of the first two words, uppercased: "Ada Lovelace" → "AL". */
export function initials(name: string): string {
  const letters = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0]!.toUpperCase());
  return letters.join("") || "?";
}
