// The icons an automation can have. Pure, so it can be tested with `node --test`; what each looks
// like is in `components/automations/AutomationIcon.tsx`.

/** In the order the picker shows them. Rust keeps any short word of letters. */
export const AUTOMATION_ICONS = [
  "bolt",
  "commit",
  "branch",
  "pull",
  "code",
  "terminal",
  "bug",
  "flask",
  "fileCheck",
  "todo",
  "search",
  "wrench",
  "refresh",
  "package",
  "unplug",
  "rocket",
  "book",
  "scroll",
  "message",
  "calendar",
  "bell",
  "chart",
  "gauge",
  "globe",
  "shieldCheck",
  "shieldAlert",
  "key",
  "database",
  "server",
  "cloud",
  "palette",
  "languages",
] as const;

export type AutomationIconId = (typeof AUTOMATION_ICONS)[number];

/** The one a new automation has. The same as Rust's `default_icon`. */
export const DEFAULT_ICON: AutomationIconId = "bolt";

/** A saved icon, or the default one for what this build doesn't have. */
export const iconOf = (id: string): AutomationIconId => AUTOMATION_ICONS.find((icon) => icon === id) ?? DEFAULT_ICON;

/** How many a row of the picker has. */
export const ICON_COLUMNS = 8;

/** Where an arrow key goes from `at` in the picker's grid, `null` for another key. It stays at the ends. */
export function moveInGrid(key: string, at: number, count: number = AUTOMATION_ICONS.length): number | null {
  const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -ICON_COLUMNS, ArrowDown: ICON_COLUMNS };
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const step = steps[key];
  if (step === undefined) return null;
  const next = at + step;
  return next < 0 || next >= count ? at : next;
}
