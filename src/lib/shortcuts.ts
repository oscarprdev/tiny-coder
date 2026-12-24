/** The app's global shortcuts. A combo is a string such as `alt+meta+b`: modifiers in a fixed order, then the key. */

export type CommandId =
  | "search"
  | "settings"
  | "openProject"
  | "newThread"
  | "toggleSidebar"
  | "togglePanel"
  | "toggleTerminal"
  | "toggleChanges"
  | "toggleFiles"
  | "goBack"
  | "goForward"
  | "openAutomations";

export interface CommandInfo {
  id: CommandId;
  label: string;
  /** The combo it ships with. */
  default: string;
}

export const COMMANDS: CommandInfo[] = [
  { id: "search", label: "Search", default: "meta+p" },
  { id: "settings", label: "Settings", default: "meta+," },
  { id: "openProject", label: "Open project", default: "meta+o" },
  { id: "newThread", label: "New thread", default: "meta+n" },
  { id: "toggleSidebar", label: "Toggle sidebar", default: "meta+b" },
  { id: "togglePanel", label: "Toggle side panel", default: "alt+meta+b" },
  { id: "toggleTerminal", label: "Toggle terminal", default: "meta+j" },
  // VS Code's keys for source control and the explorer. Last, so a combo saved for a command above keeps winning.
  { id: "toggleChanges", label: "Toggle changes", default: "shift+meta+g" },
  { id: "toggleFiles", label: "Toggle files", default: "shift+meta+e" },
  { id: "goBack", label: "Go back", default: "ctrl+-" },
  { id: "goForward", label: "Go forward", default: "ctrl+shift+-" },
  { id: "openAutomations", label: "Open automations", default: "shift+meta+a" },
];

/** Overrides the user saved; a command without one keeps its default. */
export type Overrides = Partial<Record<CommandId, string>>;

/** Combos the system or the editor already use. */
const RESERVED = new Set(["q", "w", "c", "v", "x", "a", "z", "s", "m", "h"].map((k) => `meta+${k}`));

const MODIFIER_CODES = /^(Meta|Control|Alt|Shift)(Left|Right)$/;

const PUNCTUATION: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
};

/** The key of an event by physical position, so Option does not turn B into ∫. */
function keyOf(e: KeyboardEvent): string | null {
  if (MODIFIER_CODES.test(e.code)) return null;
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(e.code)) return e.code.slice(5);
  if (/^F\d{1,2}$/.test(e.code)) return e.code.toLowerCase();
  return PUNCTUATION[e.code] ?? null;
}

/** The combo an event presses, or `null` for a lone modifier or a key that cannot be bound. */
export function comboFromEvent(e: KeyboardEvent): string | null {
  const key = keyOf(e);
  if (!key) return null;
  const mods = [e.ctrlKey && "ctrl", e.altKey && "alt", e.shiftKey && "shift", e.metaKey && "meta"].filter(Boolean);
  return [...mods, key].join("+");
}

const SYMBOLS: Record<string, string> = { ctrl: "⌃", alt: "⌥", shift: "⇧", meta: "⌘" };

/** `alt+meta+b` as `⌥⌘B`. */
export function formatCombo(combo: string): string {
  const parts = combo.split("+");
  // A "+" key is never bound, so the last part is always the key.
  const key = parts.pop() ?? "";
  return parts.map((p) => SYMBOLS[p] ?? p).join("") + key.toUpperCase();
}

export function effectiveCombo(id: CommandId, overrides: Overrides): string {
  return overrides[id] ?? COMMANDS.find((c) => c.id === id)!.default;
}

/** The command a combo triggers, if any. */
export function commandFor(combo: string, overrides: Overrides): CommandId | null {
  return COMMANDS.find((c) => effectiveCombo(c.id, overrides) === combo)?.id ?? null;
}

/** Why `combo` cannot be given to `id`, or `null` when it can. */
export function validateCombo(id: CommandId, combo: string, overrides: Overrides): string | null {
  const parts = combo.split("+");
  if (!parts.some((p) => p === "meta" || p === "ctrl" || p === "alt")) return "Use ⌘, ⌃ or ⌥ with a key";
  if (RESERVED.has(combo)) return `${formatCombo(combo)} is reserved`;
  const other = COMMANDS.find((c) => c.id !== id && effectiveCombo(c.id, overrides) === combo);
  return other ? `Already used by ${other.label}` : null;
}
