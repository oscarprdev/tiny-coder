export type RunState = "running" | "paused" | "stopping";

/**
 * Where a sub-agent's parallel run stands, for what its card and window offer. Null for one with
 * nothing to stop or pause: over, or one of the provider's own, which lives in its turn's process.
 */
export function runState(run: { paused: boolean; stopping: boolean } | undefined, output: string | null | undefined): RunState | null {
  if (!run || output != null) return null;
  if (run.stopping) return "stopping";
  return run.paused ? "paused" : "running";
}
