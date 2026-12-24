/** The colour of a sub-agent's type. No imports to run, so it is tested alone. */

const HUES = 12;
/** A start picked so that the common types all differ. */
const SEED = 2166136261;

/** A hue in degrees that looks picked at random, and is always the same for a type. */
export function typeHue(type: string): number {
  let hash = SEED;
  for (const char of type.trim().toLowerCase()) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return (hash % HUES) * (360 / HUES);
}
