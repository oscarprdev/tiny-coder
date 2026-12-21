import type { Message, StepKind, ToolStep } from "./types";

/** What the agent did, in order: a text it wrote along the way, or a run of steps. */
export type WorkBlock = { kind: "text"; message: Message } | { kind: "steps"; id: string; steps: Message[] };

export type ChatItem =
  | { kind: "message"; message: Message }
  | {
      kind: "turn";
      id: string;
      /** Everything before the answer: steps and the texts between them. */
      work: WorkBlock[];
      /** The answer: the last text, once the turn is over. */
      final: Message | null;
      /** "Stopped" and "Interrupted" lines. */
      notes: Message[];
      durationMs: number | null;
      /** When the turn ended. */
      endedAt: number;
      /** The turn is still running: no answer yet, the work stays open. */
      live: boolean;
    };

/** The run of agent messages between two user messages (or dividers) as one turn. */
function buildTurn(run: Message[], live: boolean): ChatItem {
  const notes = run.filter((m) => m.role === "activity");
  const body = run.filter((m) => m.role !== "activity");
  const last = body[body.length - 1];
  const final = !live && last?.role === "assistant" ? last : null;
  const work: WorkBlock[] = [];
  for (const message of final ? body.slice(0, -1) : body) {
    if (message.role === "step") {
      const tail = work[work.length - 1];
      if (tail?.kind === "steps") tail.steps.push(message);
      else work.push({ kind: "steps", id: message.id, steps: [message] });
    } else {
      work.push({ kind: "text", message });
    }
  }
  return {
    kind: "turn",
    id: run[0]!.id,
    work,
    final,
    notes,
    durationMs: run.find((m) => m.durationMs != null)?.durationMs ?? null,
    endedAt: run[run.length - 1]!.createdAt,
    live,
  };
}

/** Groups the thread's messages: dividers and user messages stay as they are, the agent's messages become turns. */
export function groupTurns(messages: Message[], running: boolean): ChatItem[] {
  const items: ChatItem[] = [];
  let run: Message[] = [];
  const flush = (live: boolean) => {
    if (run.length > 0) items.push(buildTurn(run, live));
    run = [];
  };
  for (const message of messages) {
    if (message.role === "assistant" || message.role === "step" || message.role === "activity") {
      run.push(message);
    } else {
      flush(false);
      items.push({ kind: "message", message });
    }
  }
  flush(running);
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
export function summarizeSteps(steps: ToolStep[]): string {
  const counts = new Map<StepKind, number>();
  for (const step of steps) if (step.kind !== "thought") counts.set(step.kind, (counts.get(step.kind) ?? 0) + 1);
  const parts = [...counts].map(([kind, n]) => PHRASES[kind]!(n));
  if (parts.length === 0) return "Thought";
  const text = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return text[0]!.toUpperCase() + text.slice(1);
}
