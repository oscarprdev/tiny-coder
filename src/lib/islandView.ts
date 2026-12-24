/** Which use of the action island shows. No imports to run, so it is tested alone. */
import type { PullRequestPlan } from "./types.ts";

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

/** A form the island is asked for from elsewhere, so no dialog opens for it. */
export type IslandRequest = { rootId: string } & (
  | { action: "merge"; number: number }
  | { action: "create"; branch: string; plan: PullRequestPlan }
);

/** What the island on screen can take a form for. */
export interface FormTaker {
  rootId: string;
  branch: string | null;
  /** No agent works nor asks, git is known and there is a chat for the island to sit on. */
  ready: boolean;
  /** The branch's pull requests that can be asked about merging. */
  mergeable: number[];
}

export function takesForm(island: FormTaker, request: IslandRequest): boolean {
  if (!island.ready || request.rootId !== island.rootId) return false;
  return request.action === "merge" ? island.mergeable.includes(request.number) : request.branch === island.branch;
}

export interface FormFacts {
  /** It says itself what it is about, so it needs none of the island's actions. */
  standalone: boolean;
  quiet: boolean;
  /** A sub-agent is open over the island. */
  covered: boolean;
  /** How many actions the island offers. */
  actions: number;
  /** What it is about is not there any more. */
  gone: boolean;
}

/** An open form goes for good: it must not come back by surprise. */
export function isFormStale({ standalone, quiet, covered, actions, gone }: FormFacts): boolean {
  return !quiet || covered || gone || (!standalone && actions === 0);
}
