import { EFFORTS } from "./effort.ts";
import { hasProvider, providerOf, PROVIDERS } from "./providers.ts";
import type { ModelInfo, Provider } from "./types";

export const DEFAULT_MODEL = "sonnet";

/** The user's switches, only where they differ from the default. */
export type ModelOverrides = Record<string, boolean>;

/** Current models are on and older ones off until the user says otherwise. */
export const isEnabled = (model: ModelInfo, overrides: ModelOverrides) => overrides[model.id] ?? !model.overflow;

/**
 * What a thread with no model of its own starts with: the last one used, while it can still
 * be picked. Only models of a connected provider count. With all of those switched off one of
 * them still wins over a provider that is not connected.
 */
export function startingModel(
  last: string,
  models: ModelInfo[],
  overrides: ModelOverrides,
  connected: Record<Provider, boolean>,
): string {
  const reachable = models.filter((m) => connected[m.provider]);
  const enabled = reachable.filter((m) => isEnabled(m, overrides));
  const pool = enabled.length > 0 ? enabled : reachable;
  if (pool.some((m) => m.id === last)) return last;
  // Nothing to choose from (no list yet, or nothing connected): keep the last one, if it can run.
  return (pool.find((m) => m.id === DEFAULT_MODEL) ?? pool[0])?.id ?? (hasProvider(last) ? last : DEFAULT_MODEL);
}

/**
 * The model of a bot's chat, which only takes providers with the app's tools: its own if it is of
 * one, else `startingModel` among theirs. Null when none of them is connected, undefined before
 * there is a list.
 */
export function toolModel(
  own: string | null,
  last: string,
  models: ModelInfo[],
  overrides: ModelOverrides,
  connected: Record<Provider, boolean>,
): string | null | undefined {
  if (models.length === 0) return undefined;
  const able = models.filter((m) => PROVIDERS[m.provider].mcp);
  if (!able.some((m) => connected[m.provider])) return null;
  return own && PROVIDERS[providerOf(own)].mcp ? own : startingModel(last, able, overrides, connected);
}

/**
 * The effort a turn runs with, for the picker to show: the chosen one, else the closest one
 * below it that the model takes. Rust applies the same rule to what its CLI gets only, so the
 * chosen level is what gets sent and saved.
 */
export function effortFor(chosen: string, model: ModelInfo | undefined): string {
  const taken = model?.efforts;
  // Few models take this one, so it needs a list that says so.
  if (!taken) return chosen === "ultra" ? "max" : chosen;
  if (taken.length === 0 || taken.includes(chosen)) return chosen;
  const rank = (id: string) => EFFORTS.findIndex((e) => e.id === id);
  const lower = taken.filter((id) => rank(id) < rank(chosen));
  return lower[lower.length - 1] ?? taken[0] ?? chosen;
}
