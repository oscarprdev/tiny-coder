import type { IslandRequest } from "../lib/islandView";

/**
 * How the rest of the app asks the island over the composer for a form. A direct call, so a request
 * is used once or not at all.
 */
type Take = (request: IslandRequest) => boolean;

let island: Take | null = null;

export function registerIsland(take: Take) {
  island = take;
  return () => {
    if (island === take) island = null;
  };
}

/** False when no island can take it, and the caller opens its dialog. */
export const askIsland = (request: IslandRequest) => island?.(request) ?? false;
