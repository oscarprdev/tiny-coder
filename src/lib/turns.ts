import { splitPath } from "./path.ts";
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
  /** The parallel run it is, if it is not the thread's own. */
  run: string | null;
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

/** The sub-agents a turn launched, in order. */
export function subAgents({ blocks }: TurnWork): StepNode[] {
  return blocks.flatMap((b) => (b.kind === "steps" ? b.steps : [])).filter((n) => n.step.kind === "agent");
}

/** The sub-agents of the runs that run `id` goes on from, the first one first. */
export function earlierRuns(items: ChatItem[], id: string): StepNode[] {
  const continues = (run: string) =>
    items.flatMap((i) => (i.kind === "message" && i.message.run === run ? (i.message.continues ?? []) : []))[0];
  const agentOf = (run: string) =>
    items.flatMap((i) => (i.kind === "turn" && i.run === run ? subAgents(i.work) : [])).find((n) => n.step.id === run);
  const seen = new Set([id]);
  const earlier: StepNode[] = [];
  // A file edited by hand may make a circle.
  for (let run = continues(id); run && !seen.has(run); run = continues(run)) {
    seen.add(run);
    const agent = agentOf(run);
    if (agent) earlier.unshift(agent);
  }
  return earlier;
}

/** A skill a turn used. `loading` with the turn over means it was cut off. */
export interface SkillUse {
  name: string;
  /** The model it was loaded for, which tells whose skill it is; unset for one of Claude's. */
  model?: string | null;
  state: "loading" | "loaded" | "failed";
}

/** Which state shows when a skill was asked for more than once: the best that happened. */
const SKILL_RANK: Record<SkillUse["state"], number> = { failed: 0, loading: 1, loaded: 2 };

/** The skills a turn loaded, its sub-agents' included, each once in the order it first came up. */
export function skillsUsed({ blocks }: TurnWork): SkillUse[] {
  const used = new Map<string, SkillUse>();
  const visit = ({ step, children }: StepNode) => {
    if (step.skill) {
      const state = step.output == null ? "loading" : step.isError ? "failed" : "loaded";
      const known = used.get(step.skill);
      if (!known || SKILL_RANK[state] > SKILL_RANK[known.state]) {
        used.set(step.skill, { name: step.skill, model: step.skillModel, state });
      }
    }
    children.forEach(visit);
  };
  for (const block of blocks) if (block.kind === "steps") block.steps.forEach(visit);
  return [...used.values()];
}

/**
 * The last sentence of what the agent said, as plain text for a status line. Null when its last
 * line does not read as one: a list, a heading, a table, a quote, code, a question, a fragment.
 */
export function saidLine(text: string): string | null {
  const line = text.split("\n").map((l) => l.trim()).filter(Boolean).pop();
  if (!line || /^([-*+]\s|\d+[.)]\s|#{1,6}\s|[>|]|```|~~~)/.test(line)) return null;
  const plain = line
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    // Emphasis opens after a space or a bracket, so globs and products keep their stars.
    .replace(/(^|[\s("'])(\*{1,3})(?![\s*])([^*]*[^\s*])\2/g, "$1$3")
    .replace(/`/g, "");
  // Split where a space follows the stop, so `app.css` stays whole.
  const sentence = plain.replace(/([.!?…])\s+/g, "$1\n").split("\n").pop()!;
  if (/\?["')\]]*$/.test(sentence)) return null;
  const said = sentence.replace(/[\s.:!…]+$/, "");
  return said.split(/\s+/).length < 3 || said.length > 90 ? null : said;
}

/** A running step by its kind, for the status line. */
function stepLabel({ kind, name, target }: ToolStep): string {
  if (kind === "run") return "Running a command";
  if (kind === "web") return name === "WebSearch" ? "Searching the web" : "Fetching a page";
  if (!target) return "Working";
  switch (kind) {
    case "read":
      return `Reading ${splitPath(target).name}`;
    case "edit":
      return `Editing ${splitPath(target).name}`;
    case "write":
      return `Writing ${splitPath(target).name}`;
    case "search":
      return `Searching for ${target}`;
    default:
      return "Working";
  }
}

/**
 * What the agent is on while it writes nothing, the most telling first: the command it described,
 * its checklist, its sub-agents, what it last said, the step that is running.
 */
export function workStatus({ blocks, tasks }: TurnWork): string {
  const running = blocks.flatMap((b) => (b.kind === "steps" ? b.steps : [])).map((n) => n.step).filter((s) => s.output == null);
  const own = running.filter((s) => s.kind !== "agent").pop();
  if (own?.kind === "run" && own.detail) return own.detail;
  const task = tasks.find((t) => t.status === "inProgress");
  if (task) return task.active || task.title;
  if (!own && running.length > 0) {
    return running.length === 1 ? running[0]!.target || "Running a sub-agent" : `Running ${running.length} sub-agents`;
  }
  // A text that ends the blocks is right above the status line already.
  const text = blocks.flatMap((b) => (b.kind === "text" ? [b] : [])).pop();
  const said = text && text !== blocks[blocks.length - 1] ? saidLine(text.text) : null;
  if (said) return said;
  return own ? stepLabel(own) : "Thinking";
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
    run: first.run ?? null,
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
      // What ran in parallel is a turn of its own, whatever comes right before it.
      if (run[0] && run[0].run !== message.run) flush();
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
