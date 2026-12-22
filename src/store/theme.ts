import { create } from "zustand";

export type Theme = "dark" | "light";

/** The themes to pick from, each in dark and light. Their colours are in `styles/themes.css`. */
export const PALETTES = [
  { id: "default", label: "Default" },
  { id: "one", label: "One" },
  { id: "github", label: "GitHub" },
  { id: "dracula", label: "Dracula" },
  { id: "tokyo-night", label: "Tokyo Night" },
  { id: "catppuccin", label: "Catppuccin" },
  { id: "gruvbox", label: "Gruvbox" },
  { id: "solarized", label: "Solarized" },
] as const;

export type Palette = (typeof PALETTES)[number]["id"];

const THEME_KEY = "tiny-coder:theme";
const PALETTE_KEY = "tiny-coder:palette";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode or a full disk: the choice lasts until the app closes.
  }
}

interface ThemeState {
  theme: Theme;
  palette: Palette;
  setTheme: (theme: Theme) => void;
  setPalette: (palette: Palette) => void;
}

/** Starts from what `index.html` applied before the first paint. */
export const useTheme = create<ThemeState>((set) => ({
  theme: read(THEME_KEY) === "light" ? "light" : "dark",
  palette: PALETTES.find((p) => p.id === read(PALETTE_KEY))?.id ?? "default",
  setTheme: (theme) => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", theme);
    write(THEME_KEY, theme);
    set({ theme });
  },
  setPalette: (palette) => {
    document.documentElement.dataset.palette = palette;
    write(PALETTE_KEY, palette);
    set({ palette });
  },
}));
