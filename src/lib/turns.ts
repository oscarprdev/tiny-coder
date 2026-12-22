import type { Message, StepKind, SubTask, ToolStep } from "./types";

/** A step and, when it is a sub-agent, what it did itself: its steps and the texts between them. */
export interface StepNode {
  step: ToolStep;
  /** When it started, to count while it runs. */
  startedAt: number;
  children: StepNode[];
}

/** What the agent did, in order: a text it wrote along the way, or a run of steps. */
export type WorkBlock = { kind: "text"; id: string; text: string } | { kind: "steps"; id: string; steps: StepNode[] };

export interface TurnWork {
  blocks: WorkBlock[];
  /** The agent's checklist, if it kept one. */
  tasks: SubTask[];
}

export interface TurnItem {
  kind: "turn";
  id: string;
  /** Everything before the answer: steps and the texts between them. */
  work: TurnWork;
  /** The answer: the last text. */
  final: Message | null;
  /** "Stopped" and "Interrupted" lines. */
  notes: Message[];
  durationMs: number | null;
  /** When the turn ended. */
  endedAt: number;
}

export type ChatItem = { kind: "message"; message: Message } | TurnItem;

/**
 * A turn's texts and steps as blocks. Sub-agents work in the background, so their steps arrive
 * between those of the agent: each one goes under the row of its sub-agent instead.
 */
export function buildWork(messages: Message[]): TurnWork {
  const blocks: WorkBlock[] = [];
  const nodes = new Map<string, StepNode>();
  let tasks: SubTask[] = [];
  for (const message of messages) {
    const { step } = message;
    if (!step) {
      blocks.push({ kind: "text", id: message.id, text: message.text });
      continue;
    }
    if (step.tasks) {
      tasks = step.tasks;
      continue;
    }
    const node: StepNode = { step, startedAt: message.createdAt, children: [] };
    nodes.set(step.id, node);
    const parent = step.parentId ? nodes.get(step.parentId) : undefined;
    if (parent) parent.children.push(node);
    else addStep(blocks, node, message.id);
  }
  return { blocks, tasks };
}

/** Adds a step to the run of steps the blocks end with, or starts one. */
function addStep(blocks: WorkBlock[], node: StepNode, id: string) {
  const tail = blocks[blocks.length - 1];
  if (tail?.kind === "steps") tail.steps.push(node);
  else blocks.push({ kind: "steps", id, steps: [node] });
}

/** What a sub-agent did, as the blocks of a turn. Its last text is left out when it is its report, which shows apart. */
export function agentBlocks({ step, children }: StepNode): WorkBlock[] {
  const blocks: WorkBlock[] = [];
  for (const node of children) {
    const { id, text } = node.step;
    if (text) blocks.push({ kind: "text", id, text });
    else addStep(blocks, node, id);
  }
  const last = blocks[blocks.length - 1];
  if (last?.kind === "text" && last.text === step.output?.trim()) blocks.pop();
  return blocks;
}

/** Whether two nodes show the same. Steps are replaced when they change, never edited. */
export function sameNode(a: StepNode, b: StepNode): boolean {
  return a.step === b.step && a.children.length === b.children.length && a.children.every((c, i) => sameNode(c, b.children[i]!));
}

/** Turns already built, by their first message, so a new message does not redraw the whole thread. */
const built = new WeakMap<Message, { run: Message[]; item: TurnItem }>();

/** The run of agent messages between two user messages (or dividers) as one turn. */
function buildTurn(run: Message[]): TurnItem {
  const first = run[0]!;
  const known = built.get(first);
  if (known && known.run.length === run.length && known.run.every((m, i) => m === run[i])) return known.item;

  const notes = run.filter((m) => m.role === "activity");
  const body = run.filter((m) => m.role !== "activity");
  const last = body[body.length - 1];
  const final = last?.role === "assistant" ? last : null;
  const item: TurnItem = {
    kind: "turn",
    id: first.id,
    work: buildWork(final ? body.slice(0, -1) : body),
    final,
    notes,
    durationMs: run.find((m) => m.durationMs != null)?.durationMs ?? null,
    endedAt: run[run.length - 1]!.createdAt,
  };
  built.set(first, { run, item });
  return item;
}

/** Groups the saved messages: dividers and user messages stay as they are, the agent's messages become turns. */
export function groupTurns(messages: Message[]): ChatItem[] {
  const items: ChatItem[] = [];
  let run: Message[] = [];
  const flush = () => {
    if (run.length > 0) items.push(buildTurn(run));
    run = [];
  };
  for (const message of messages) {
    if (message.role === "assistant" || message.role === "step" || message.role === "activity") {
      run.push(message);
    } else {
      flush();
      items.push({ kind: "message", message });
    }
  }
  flush();
  return items;
}

/** "57s", "1m 12s", "2h 3m". */
export function formatDuration(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${total % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** "840", "3.4k", "120k". */
export function formatCount(n: number): string {
  if (n < 1000) return String(n);
  const k = n / 1000;
  return `${k < 10 ? k.toFixed(1).replace(/\.0$/, "") : Math.round(k)}k`;
}

/** The time of day, in the user's format. */
export function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);

/** The phrase one kind of step adds to a group's title. */
const PHRASES: Partial<Record<StepKind, (n: number) => string>> = {
  read: (n) => `read ${plural(n, "a file", "files")}`,
  edit: (n) => `edited ${plural(n, "a file", "files")}`,
  write: (n) => `wrote ${plural(n, "a file", "files")}`,
  run: (n) => `ran ${plural(n, "a command", "commands")}`,
  search: (n) => `ran ${plural(n, "a search", "searches")}`,
  web: (n) => `made ${plural(n, "a web request", "web requests")}`,
  agent: (n) => `ran ${plural(n, "a sub-agent", "sub-agents")}`,
  other: (n) => `used ${plural(n, "a tool", "tools")}`,
};

/** "Read 4 files and ran a command": what a run of steps did, in the order it did it. */
export function summarizeSteps(steps: StepNode[]): string {
  const counts = new Map<StepKind, number>();
  for (const { step } of steps) if (step.kind !== "thought") counts.set(step.kind, (counts.get(step.kind) ?? 0) + 1);
  const parts = [...counts].map(([kind, n]) => PHRASES[kind]!(n));
  if (parts.length === 0) return "Thought";
  const text = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return text[0]!.toUpperCase() + text.slice(1);
}
