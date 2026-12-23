/** What a stack of sub-agents says and in which order it holds them. No imports to run, so it is tested alone. */

interface Agent {
  startedAt: number;
  step: { output?: string | null; isError: boolean; durationMs?: number | null };
}

/** "2 of 5 done · 1 failed", as text and numbers, so the numbers can roll. */
export function tallyParts(agents: Agent[], live: boolean): (string | number)[] {
  const failed = agents.filter((a) => a.step.output != null && a.step.isError).length;
  const unfinished = agents.filter((a) => a.step.output == null).length;
  const done = agents.length - failed - unfinished;
  if (done === agents.length) return ["All ", done, " done"];
  const parts: (string | number)[] = [done, " of ", agents.length, " done"];
  if (failed > 0) parts.push(" · ", failed, " failed");
  // While the turn runs, those are still running.
  if (!live && unfinished > 0) parts.push(" · ", unfinished, " not finished");
  return parts;
}

const finishedAt = ({ startedAt, step }: Agent) => startedAt + (step.durationMs ?? 0);

/** The last to finish first. */
export function byFinish<T extends Agent>(agents: T[]): T[] {
  return [...agents].sort((a, b) => finishedAt(b) - finishedAt(a));
}
