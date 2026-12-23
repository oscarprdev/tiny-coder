/** A key of the keyboard over an empty thread's question (`components/chat/GhostKeys.tsx`). */
export interface GhostKey {
  /** The physical key, as in `KeyboardEvent.code`. */
  code: string;
  label: string;
  /** Next to a letter's, which is 1. */
  width: number;
}

const key = (code: string, label: string, width = 1): GhostKey => ({ code, label, width });
const letters = (row: string) => [...row].map((letter) => key(`Key${letter}`, letter));

export const ROWS: GhostKey[][] = [
  [
    key("Tab", "tab", 1.5),
    ...letters("QWERTYUIOP"),
    key("BracketLeft", "["),
    key("BracketRight", "]"),
    key("Backslash", "\\"),
  ],
  [
    key("CapsLock", "caps", 1.75),
    ...letters("ASDFGHJKL"),
    key("Semicolon", ";"),
    key("Quote", "'"),
    key("Enter", "return", 1.75),
  ],
  [
    key("ShiftLeft", "shift", 2.25),
    ...letters("ZXCVBNM"),
    key("Comma", ","),
    key("Period", "."),
    key("Slash", "/"),
    key("ShiftRight", "shift", 2.25),
  ],
  [
    key("Fn", "fn"),
    key("ControlLeft", "⌃"),
    key("AltLeft", "⌥"),
    key("MetaLeft", "⌘", 1.25),
    key("Space", "", 7),
    key("MetaRight", "⌘", 1.25),
    key("AltRight", "⌥"),
    key("ControlRight", "⌃"),
  ],
];

/**
 * When the demo presses each key, in seconds: "think code play", then Return. The second space is
 * only a pause, so no key comes twice and one animation each is enough; the loop is as long as the
 * animations of `.is-typed`.
 */
export const DEMO: Record<string, number> = {
  KeyT: 0.6,
  KeyH: 0.96,
  KeyI: 1.38,
  KeyN: 1.72,
  KeyK: 2.16,
  Space: 2.58,
  KeyC: 3.08,
  KeyO: 3.44,
  KeyD: 3.88,
  KeyE: 4.24,
  KeyP: 4.98,
  KeyL: 5.34,
  KeyA: 5.78,
  KeyY: 6.12,
  Enter: 6.84,
};

const CODES = new Set(ROWS.flat().map(({ code }) => code));
/** The keys that say what they type. */
const BY_LABEL = new Map(
  ROWS.flat()
    .filter(({ label }) => label.length === 1 && label <= "~")
    .map(({ label, code }) => [label, code]),
);

/**
 * The board's key for one pressed by the user: the one that says what it types, so it is right on
 * any layout, else the one in the same place. Null when the board has neither.
 */
export function codeOf({ key: typed, code }: { key: string; code: string }): string | null {
  const said = BY_LABEL.get(typed.toUpperCase());
  if (said) return said;
  if (code === "NumpadEnter") return "Enter";
  return CODES.has(code) ? code : null;
}
