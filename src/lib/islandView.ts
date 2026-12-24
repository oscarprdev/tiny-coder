/** Which use of the action island shows. No imports to run, so it is tested alone. */

export type IslandUse = "agent" | "question" | "agents" | "git" | "fresh";

export interface IslandFacts {
  /** The user opened a sub-agent of this thread. */
  opened: boolean;
  /** A question waits and is not dismissed. */
  asking: boolean;
  /** An agent is at work: on the thread's turn or on a parallel run. */
  working: boolean;
  /** Sub-agents are at work. */
  agents: boolean;
  /** The branch has a next step. */
  git: boolean;
  /** The branch is merged. */
  merged: boolean;
}

export interface IslandPick {
  /** What the closed chip is about, and what closing a sub-agent gives back. Null: no island. */
  chip: IslandUse | null;
  /** The opened sub-agent covers it. */
  covered: boolean;
}

export function pickIsland({ opened, asking, working, agents, git, merged }: IslandFacts): IslandPick {
  const idle = git ? "git" : merged ? "fresh" : null;
  const due = asking ? "question" : working ? (agents ? "agents" : null) : idle;
  return { chip: due ?? (opened ? "agent" : null), covered: opened };
}
