// The fonts the user picked. Only overrides are kept: without one, the stacks of `app.css` apply.
// `index.html` applies the same thing before the first paint; `fonts.test.ts` keeps them equal.

import type { FontFamily } from "./types";

export type FontRole = "interface" | "code" | "terminal";
export type FontOverrides = Partial<Record<FontRole, string>>;

export const FONTS_KEY = "tiny-coder:fonts";

/** Each role's token and what follows the chosen family, for when it is uninstalled. */
const TOKENS: Record<FontRole, { token: string; fallback: string }> = {
  interface: { token: "--font", fallback: "var(--font-default)" },
  code: { token: "--mono", fallback: "var(--mono-default)" },
  // The terminal's default is what Code uses.
  terminal: { token: "--terminal-font", fallback: "var(--mono)" },
};

const ROLES = Object.keys(TOKENS) as FontRole[];

const usable = (name: unknown): name is string => typeof name === "string" && name.trim() !== "" && !/\p{Cc}/u.test(name);

export function parseFontOverrides(raw: string | null): FontOverrides {
  let saved: unknown = null;
  try {
    saved = raw === null ? null : JSON.parse(raw);
  } catch {
    // A damaged value is no choice at all.
  }
  const overrides: FontOverrides = {};
  if (typeof saved !== "object" || saved === null) return overrides;
  for (const role of ROLES) {
    const name = (saved as Record<string, unknown>)[role];
    if (usable(name)) overrides[role] = name;
  }
  return overrides;
}

/** A family name as a CSS string. */
export const quoteFamily = (name: string) => `"${name.replace(/["\\]/g, "\\$&")}"`;

/** The value of each token on `<html>`; null leaves the stylesheet's. */
export function fontVariables(overrides: FontOverrides): Record<string, string | null> {
  return Object.fromEntries(
    ROLES.map((role) => {
      const { token, fallback } = TOKENS[role];
      const name = overrides[role];
      return [token, name ? `${quoteFamily(name)}, ${fallback}` : null];
    }),
  );
}

export function applyFontVariables(style: CSSStyleDeclaration, overrides: FontOverrides) {
  for (const [token, value] of Object.entries(fontVariables(overrides))) {
    if (value === null) style.removeProperty(token);
    else style.setProperty(token, value);
  }
}

/** The overrides after picking `name` for a role; null goes back to its default. */
export function withFont(overrides: FontOverrides, role: FontRole, name: string | null): FontOverrides {
  const { [role]: _, ...rest } = overrides;
  return name === null ? rest : { ...rest, [role]: name };
}

/** What a role's picker lists for a search: code and terminal only take monospaced families. */
export function fontChoices(families: FontFamily[], role: FontRole, query: string): FontFamily[] {
  const allowed = role === "interface" ? families : families.filter((f) => f.monospace);
  const needle = query.trim().toLowerCase();
  if (!needle) return allowed;
  const starting = allowed.filter((f) => f.name.toLowerCase().startsWith(needle));
  const containing = allowed.filter((f) => f.name.toLowerCase().indexOf(needle) > 0);
  return [...starting, ...containing];
}

export const defaultLabel = (role: FontRole) => (role === "terminal" ? "Same as Code" : "Default");

/** A picker's rows: null is the default entry, which a search only keeps when it names it. */
export function fontRows(families: FontFamily[], role: FontRole, query: string): (string | null)[] {
  const names = fontChoices(families, role, query).map((f) => f.name);
  return defaultLabel(role).toLowerCase().includes(query.trim().toLowerCase()) ? [null, ...names] : names;
}
