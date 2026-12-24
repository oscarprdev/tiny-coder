/** What sub-agents add up to and in which order they are held. No imports to run, so it is tested alone. */

interface Agent {
  startedAt: number;
  step: { output?: string | null; isError: boolean; durationMs?: number | null };
}

const atWork = ({ step }: Agent) => step.output == null;
const failures = (agents: Agent[]) => agents.filter((a) => !atWork(a) && a.step.isError).length;

/** Of a finished turn: "2 of 5 · 1 failed", as text and numbers, so the numbers can roll. */
export function tallyParts(agents: Agent[]): (string | number)[] {
  const failed = failures(agents);
  const unfinished = agents.filter(atWork).length;
  const parts: (string | number)[] = [agents.length - failed - unfinished, " of ", agents.length];
  if (failed > 0) parts.push(" · ", failed, " failed");
  if (unfinished > 0) parts.push(" · ", unfinished, " not finished");
  return parts;
}

/** Of a running turn: what the island's chip says. */
export function islandTally(agents: Agent[]) {
  const working = agents.filter(atWork).length;
  const failed = failures(agents);
  const title = agents.length === 1 ? "Sub-agent" : "Sub-agents";
  const detail: (string | number)[] = [working || agents.length, "/", agents.length];
  if (failed > 0) detail.push(" · ", failed, " failed");
  // The chip's icon says the state; `label` puts it in words.
  return { working, failed, title, label: `${title} ${working > 0 ? "working" : "completed"}`, detail };
}

const finishedAt = ({ startedAt, step }: Agent) => startedAt + (step.durationMs ?? 0);

/** The last to finish first. */
export function byFinish<T extends Agent>(agents: T[]): T[] {
  return [...agents].sort((a, b) => finishedAt(b) - finishedAt(a));
}

/** Those at work first, in the order given, then the others by `byFinish`. */
export function byStatus<T extends Agent>(agents: T[]): T[] {
  return [...agents.filter(atWork), ...byFinish(agents.filter((a) => !atWork(a)))];
}
