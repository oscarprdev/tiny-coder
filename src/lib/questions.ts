// The questions an agent asks with options: fenced `question` blocks of JSON, which the agent is
// told to write (`services::questions`).
import type { Message } from "./types";

export interface AgentQuestion {
  question: string;
  options: string[];
  multiple: boolean;
}

/** A whole block, its JSON captured. A longer fence is taken whole first, so a block quoted in one asks nothing. */
const BLOCK = /^[ \t]*(`{4,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$|^[ \t]*```question[ \t]*\n([\s\S]*?)^[ \t]*```[ \t]*$/gm;
/** A block with no closing fence yet, to the end of the text. */
const OPEN_BLOCK = /^[ \t]*```question[ \t]*$(?![\s\S]*?^[ \t]*```[ \t]*$)[\s\S]*/m;

/** The last line, while it may still turn out to open a question block. */
const OPENING_FENCE = /^[ \t]*(?:`{1,2}|```[A-Za-z]*)(?![\s\S])/m;

const clean = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

function parseQuestion(json: string | undefined): AgentQuestion | null {
  if (json === undefined) return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  const question = clean(raw.question);
  const options = Array.isArray(raw.options) ? [...new Set(raw.options.map(clean).filter(Boolean))] : [];
  return question && options.length >= 2 ? { question, options, multiple: raw.multiple === true } : null;
}

export function readQuestions(text: string): AgentQuestion[] {
  return [...text.matchAll(BLOCK)].flatMap((match) => parseQuestion(match[2]) ?? []);
}

/** The text with each valid block as a title and a list. An invalid one stays a code block. */
export function questionsAsMarkdown(text: string): string {
  return text.replace(BLOCK, (block: string, _fence: string | undefined, json: string | undefined) => {
    const asked = parseQuestion(json);
    // Apart from what is around it, which would join the title or the list's last item.
    return asked ? `\n**${asked.question}**\n\n${asked.options.map((option) => `- ${option}`).join("\n")}\n` : block;
  });
}

/** The text without its blocks, for when the questions show somewhere else. */
export function withoutQuestions(text: string): string {
  return text
    .replace(BLOCK, (block: string, _fence: string | undefined, json: string | undefined) => (parseQuestion(json) ? "" : block))
    .trimEnd();
}

/** A draft without the block still being written at its end, nor a fence whose language is. A closing
 *  fence at the very end goes too, which renders the same: take whole blocks out before this. */
export function withoutOpenQuestion(text: string): string {
  return text.replace(OPEN_BLOCK, "").replace(OPENING_FENCE, "");
}

/** Who asks what the user has yet to answer: the thread's own agent (`run` null) or a parallel run. */
export interface Asker {
  /** The message that asks. */
  id: string;
  run: string | null;
  questions: AgentQuestion[];
}

/**
 * Whether run `run` has an answer that counts: a run that continues it, while it works (in
 * `running`), and after if it completed or was stopped. One that failed, or saved no reply, leaves
 * the question to be answered again. The same rule as `check_continues` in Rust.
 */
export function isAnswered(messages: Message[], run: string, running: readonly string[]): boolean {
  return messages.some((m) => m.continues === run && Boolean(m.run) && counts(messages, m.run!, running));
}

/** A run that continues another, by its own id. */
const counts = (messages: Message[], run: string, running: readonly string[]) =>
  running.includes(run) || messages.some((m) => m.step?.id === run && !m.step.isError);

/**
 * The oldest first. The thread's own agent asks in its last reply, which parallel runs and the notes
 * after it don't change. A run asks in its last reply once it is over, until it is answered. A
 * failed attempt at answering asks nothing of its own.
 */
export function pendingAskers(messages: Message[], running: readonly string[]): Asker[] {
  const own = messages.filter((m) => !m.run && m.role !== "activity").pop();
  const spent = new Set(running);
  for (const { run, continues } of messages) {
    if (!run || !continues) continue;
    if (counts(messages, run, running)) spent.add(continues);
    else spent.add(run);
  }
  const replies = new Map<string, Message>();
  for (const m of messages) if (m.run && m.role === "assistant" && !spent.has(m.run)) replies.set(m.run, m);
  return [...(own?.role === "assistant" ? [own] : []), ...replies.values()]
    .sort((a, b) => a.createdAt - b.createdAt)
    .flatMap(({ id, run, text }) => {
      const questions = readQuestions(text);
      return questions.length > 0 ? [{ id, run: run ?? null, questions }] : [];
    });
}

/** The replies the user answered from the island: their questions show in that message. */
export function answeredQuestions(messages: Message[], running: readonly string[]): Set<string> {
  const said = messages.filter((m) => !m.run && (m.role === "user" || m.role === "assistant"));
  const own = said.filter((m, i) => {
    const next = said[i + 1];
    return m.role === "assistant" && next?.role === "user" && isAnswers(next.text);
  });
  const ofRuns = messages.flatMap(({ continues }) =>
    continues && isAnswered(messages, continues, running)
      ? messages.filter((m) => m.run === continues && m.role === "assistant").slice(-1)
      : [],
  );
  return new Set([...own, ...ofRuns].map((m) => m.id));
}

/** The message that answers: each question, then a line for each option picked. */
export function answersText(questions: AgentQuestion[], picked: string[][]): string {
  return questions
    .map(({ question, options }, i) => {
      const chosen = options.filter((option) => picked[i]?.includes(option));
      return [question, ...chosen.map((option) => `→ ${option}`)].join("\n");
    })
    .join("\n\n");
}

/** Whether a message was made by `answersText`. */
export function isAnswers(text: string): boolean {
  return /^[^\n]+\n→ /.test(text);
}
