/** The feature flags: a new one is an entry here. No imports to run, so it is tested alone. */

export const FEATURES = [
  {
    id: "copyOnSelect",
    label: "Copy on select",
    hint: "Selecting text in a file, a diff or the chat copies it",
    on: true,
  },
] as const;

export type FeatureId = (typeof FEATURES)[number]["id"];

/** What the user set differently from the defaults. */
export type FeatureOverrides = Partial<Record<FeatureId, boolean>>;

export function isFeatureOn(id: FeatureId, overrides: FeatureOverrides): boolean {
  return overrides[id] ?? FEATURES.find((feature) => feature.id === id)!.on;
}

export function setFeature(overrides: FeatureOverrides, id: FeatureId, on: boolean): FeatureOverrides {
  const next = { ...overrides };
  delete next[id];
  if (on !== isFeatureOn(id, {})) next[id] = on;
  return next;
}

/** What was stored, without anything that is not a known flag's switch. */
export function readOverrides(stored: unknown): FeatureOverrides {
  const overrides: FeatureOverrides = {};
  if (typeof stored !== "object" || stored === null) return overrides;
  for (const { id } of FEATURES) {
    const value = (stored as Record<string, unknown>)[id];
    if (typeof value === "boolean") overrides[id] = value;
  }
  return overrides;
}
