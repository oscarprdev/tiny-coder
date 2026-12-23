import type { AttachmentInfo, CodeSelection, CommentSelection, Message } from "./types";

/** A message sent while the thread's agent works: it waits here, in the order it was sent. */
export interface QueuedMessage {
  /** Also the id of its copy in the chat once it is sent. */
  id: string;
  text: string;
  attachments: AttachmentInfo[];
  references: CodeSelection[];
  comments: CommentSelection[];
  createdAt: number;
  /** "Send now" was pressed and the running turn is ending. */
  sending: boolean;
  /** The turn it waited for was stopped or failed: it only goes when the user sends it. */
  held: boolean;
  /** Runs once the message is known to be saved. */
  onSaved: () => void;
}

/** What the queue needs to know of a message. */
type Item = Pick<QueuedMessage, "id" | "sending" | "held">;

/** Marks a message as the one to send now. Null when it is gone or another is on its way already. */
export function markSending<T extends Item>(queue: T[], id: string): T[] | null {
  if (queue.some((m) => m.sending) || !queue.some((m) => m.id === id)) return null;
  return queue.map((m) => (m.id === id ? { ...m, sending: true } : m));
}

/** These wait for the user from now on. One on its way still goes. */
export function hold<T extends Item>(queue: T[]): T[] {
  return queue.map((m) => ({ ...m, held: true }));
}

/** The thread is being cleaned or removed: not even the one on its way goes any more. */
export function holdAll<T extends Item>(queue: T[]): T[] {
  return hold(queue).map((m) => ({ ...m, sending: false }));
}

/** A message that could not be saved goes back, first in line, and waits for the user. */
export function putBack<T extends Item>(queue: T[], message: T): T[] {
  return [{ ...message, sending: false, held: true }, ...queue.filter((m) => m.id !== message.id)];
}

export interface TurnOver {
  /** The agent ended the turn itself. */
  completed: boolean;
  /** The user pressed Stop, which held what was queued then: what they sent after it still goes. */
  stopped: boolean;
  /** Someone who waited for the end does what comes next (Send now, a summary, a removal). */
  taken: boolean;
}

/** What a turn leaves in the queue when it ends, and which message goes next, if any. */
export function whenOver<T extends Item>(queue: T[], { completed, stopped, taken }: TurnOver): { queue: T[]; next: T | null } {
  if (taken) return { queue, next: null };
  const left = completed || stopped ? queue : hold(queue);
  return { queue: left, next: left.find((m) => !m.held) ?? null };
}

/** The message as the chat shows it until its saved copy comes back. */
export function shownMessage(message: QueuedMessage, run?: string): Message {
  return {
    id: message.id,
    role: "user",
    text: message.text,
    createdAt: message.createdAt,
    references: message.references.map(({ path, startLine, endLine, removed }) => ({ path, startLine, endLine, removed })),
    comments: message.comments.map(({ number, commentId, author, forge, path, line }) => ({ number, commentId, author, forge, path, line })),
    attachments: message.attachments,
    ...(run && { run }),
  };
}
