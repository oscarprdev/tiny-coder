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

/** A draft without the block still being written at its end. */
export function withoutOpenQuestion(text: string): string {
  return text.replace(OPEN_BLOCK, "");
}

/** What the user has yet to answer: the questions of the thread's last reply. Parallel runs and the
 *  notes after a reply don't count. */
export function pendingQuestions(messages: Message[]): { id: string; questions: AgentQuestion[] } | null {
  const said = messages.filter((m) => !m.run && m.role !== "activity");
  const last = said[said.length - 1];
  if (last?.role !== "assistant") return null;
  const questions = readQuestions(last.text);
  return questions.length > 0 ? { id: last.id, questions } : null;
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
