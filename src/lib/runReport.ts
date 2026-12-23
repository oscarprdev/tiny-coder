// What a finished run did, read off the messages of its thread. Pure, so it can be tested with
// `node --test`.
import type { Folder } from "./automations";
import { relativePath } from "./path.ts";
import { buildWork, type StepNode } from "./turns.ts";
import type { AutomationRun, Message, Project, ToolStep, Worktree } from "./types";

export interface RunTurn {
  /** The message that asked for the run. */
  prompt: Message;
  /** What the agent saved for it. */
  reply: Message[];
}

/** What ends a turn: the next message, or a divider, which a later one leaves. */
const NEXT = ["user", "model", "summary"];

/**
 * A run's turn: the first message sent while it ran, and what follows it up to the next one. A
 * thread can hold many runs and messages of the user's, so nothing later is the run's. Messages run
 * in parallel are left out. Null when the thread no longer has it.
 */
export function runTurn(messages: Message[], { startedAt, endedAt }: Pick<AutomationRun, "startedAt" | "endedAt">): RunTurn | null {
  const during = (m: Message) => m.createdAt >= startedAt && (endedAt === null || m.createdAt <= endedAt);
  const at = messages.findIndex((m) => m.role === "user" && !m.run && during(m));
  const prompt = messages[at];
  if (!prompt) return null;
  const reply: Message[] = [];
  for (const message of messages.slice(at + 1)) {
    if (message.run) continue;
    if (NEXT.includes(message.role) || !during(message)) break;
    reply.push(message);
  }
  return { prompt, reply };
}

/**
 * The folder a run worked in: its thread's worktree when it has one, as the worktree made for a run
 * on a new branch is not on the run. Null once that folder is gone.
 */
export function runRoot(threadWorktreeId: string | null, folder: Folder, projects: Project[], worktrees: Worktree[]): string | null {
  const worktreeId = threadWorktreeId ?? folder.worktreeId;
  const root = worktreeId ? worktrees.find((w) => w.id === worktreeId) : projects.find((p) => p.id === folder.projectId);
  return root?.path ?? null;
}

export interface ChangedFile {
  /** As seen from the run's folder, else as the agent wrote it. */
  path: string;
  /** Its edits and writes, in order. */
  edits: ToolStep[];
  /** It was removed, and not written again. */
  deleted: boolean;
}

export interface RunActions {
  files: ChangedFile[];
  commands: StepNode[];
}

/** The files a turn changed and the commands it ran, its sub-agents' included. */
export function runActions(reply: Message[], rootPath: string | null): RunActions {
  const files = new Map<string, ChangedFile>();
  const commands: StepNode[] = [];
  const visit = (node: StepNode) => {
    const { kind, name, target, isError } = node.step;
    // How Codex and Cursor tell a deletion.
    const removes = kind === "other" && name === "Delete";
    if (kind === "run") commands.push(node);
    // A failed one changed nothing.
    else if ((kind === "edit" || kind === "write" || removes) && target && !isError) {
      const path = (rootPath && relativePath(target, rootPath)) || target;
      const file = files.get(path) ?? { path, edits: [], deleted: false };
      files.set(path, file);
      file.deleted = removes;
      if (!removes) file.edits.push(node.step);
    }
    node.children.forEach(visit);
  };
  for (const block of buildWork(reply).blocks) if (block.kind === "steps") block.steps.forEach(visit);
  return { files: [...files.values()], commands };
}

/** A GitHub pull request, or a merge request of GitLab on whatever host. */
const PULL_URL =
  /https?:\/\/(?:github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+|[\w.-]+(?::\d+)?(?:\/[\w.-]+)+\/-\/merge_requests\/\d+)(?![\w-])/g;

/** A command that opens a pull or merge request, or pushes: what it prints is about the run's own. */
const OPENS_OR_PUSHES = /\b(?:gh\s+pr\s+(?:create|new)|glab\s+mr\s+(?:create|new)|git(?:\s+-[Cc]\s+\S+|\s+--[\w-]+(?:=\S+)?)*\s+push)\b/;

/**
 * The pull and merge requests linked to by what the agent and its sub-agents said, and by what
 * opening one or pushing printed, each once. What was only read or listed is not the run's.
 */
export function pullLinks(reply: Message[]): string[] {
  const texts = reply.flatMap(({ role, text, step }) => {
    if (!step) return role === "assistant" ? [text] : [];
    if (step.kind === "run") return OPENS_OR_PUSHES.test(step.target) ? [step.output] : [];
    // A sub-agent's report, else something it said.
    return [step.kind === "agent" ? step.output : step.text];
  });
  return [...new Set(texts.flatMap((text) => text?.match(PULL_URL) ?? []))];
}

/** What stands for a link: GitLab's as it writes them; GitHub's as it is, which its chip words. */
export function pullLabel(url: string): string {
  const gitlab = /^https?:\/\/[^/]+\/(.+)\/-\/merge_requests\/(\d+)$/.exec(url);
  return gitlab ? `${gitlab[1]}!${gitlab[2]}` : url;
}
