// Which run of an automation has a thread to open. Pure, so it can be tested with `node --test`.
import type { AutomationRun } from "./types";

/**
 * The newest run, going before gone to an end, whose thread is still there; `runs` are newest first.
 * A skipped or missed one never ran in a thread of its own.
 */
export function runToOpen(runs: AutomationRun[], exists: (threadId: string) => boolean): AutomationRun | null {
  const ran = ({ status, threadId }: AutomationRun) =>
    status !== "skipped" && status !== "missed" && threadId !== null && exists(threadId);
  return runs.find((run) => run.status === "running" && ran(run)) ?? runs.find(ran) ?? null;
}
