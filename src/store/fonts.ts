import { create } from "zustand";
import { listFonts } from "../lib/commands";
import { sameJson } from "../lib/equal";
import { applyFontVariables, FONTS_KEY, type FontOverrides, type FontRole, parseFontOverrides, withFont } from "../lib/fonts";
import { toAppError } from "../lib/ipc";
import type { FontFamily } from "../lib/types";

function read(): FontOverrides {
  try {
    return parseFontOverrides(localStorage.getItem(FONTS_KEY));
  } catch {
    return {};
  }
}

interface FontsState {
  overrides: FontOverrides;
  /** The families installed here; null until read. */
  installed: FontFamily[] | null;
  error: string | null;
  /** Null goes back to the role's default. */
  setFont: (role: FontRole, family: string | null) => void;
  /** Shows the last list at once and reads it again behind, so new fonts appear. */
  loadInstalled: () => Promise<void>;
}

/** Starts from what `index.html` applied before the first paint. */
export const useFonts = create<FontsState>((set, get) => ({
  overrides: read(),
  installed: null,
  error: null,
  setFont: (role, family) => {
    const overrides = withFont(get().overrides, role, family);
    // Before the state changes, so whoever reacts to it measures the new font.
    applyFontVariables(document.documentElement.style, overrides);
    try {
      localStorage.setItem(FONTS_KEY, JSON.stringify(overrides));
    } catch {
      // Private mode or a full disk: the choice lasts until the app closes.
    }
    set({ overrides });
  },
  loadInstalled: async () => {
    try {
      const installed = await listFonts();
      if (!sameJson(get().installed, installed)) set({ installed });
      set({ error: null });
    } catch (e) {
      set({ error: toAppError(e).message });
    }
  },
}));
