import type { ChatItem, TurnItem } from "./turns";
import type { Message } from "./types";

/**
 * A row of the chat. `answers` is the user's message a turn or a run replies to, only when it is
 * not shown where storage has it: right under that message.
 */
export type ChatRow =
  | { kind: "message"; message: Message }
  | { kind: "turn"; item: TurnItem; answers: Message | null }
  | { kind: "live"; run: string; answers: Message | null };

/** A turn or a run at work, to be placed; or a summary, which stays put and has them placed around it. */
interface Answer {
  /** Where storage has it: a turn's own index, a run's message. */
  anchor: number;
  /** When it ended. */
  end: number;
  run: string | null | undefined;
  row?: (answers: Message | null) => ChatRow;
}

/**
 * The order the chat shows: answers in the order they ended, with the runs still at work after
 * them, so the end of the chat is what happened last. None goes above where storage has it.
 * Storage keeps each reply under its own message; this only changes what is on screen, and comes
 * from saved data alone, so it is the same after a relaunch.
 */
export function layoutChat(items: ChatItem[], runs: string[]): ChatRow[] {
  const finished: Answer[] = [];
  const live: Answer[] = [];
  // The thread's own turns and summaries never overlap: a clock set back must not reorder them.
  let ownEnd = 0;
  items.forEach((item, anchor) => {
    if (item.kind === "turn") {
      const end = item.run ? item.endedAt : (ownEnd = Math.max(ownEnd, item.endedAt));
      finished.push({ anchor, end, run: item.run, row: (answers) => ({ kind: "turn", item, answers }) });
      return;
    }
    const { role, run, createdAt } = item.message;
    if (role === "summary") {
      ownEnd = Math.max(ownEnd, createdAt);
      finished.push({ anchor, end: ownEnd, run: null });
      return;
    }
    if (role === "user" && run && runs.includes(run)) {
      live.push({ anchor, end: Infinity, run, row: (answers) => ({ kind: "live", run, answers }) });
    }
  });
  finished.sort((a, b) => a.end - b.end);

  /** The answers to show after each item. */
  const after: Answer[][] = items.map(() => []);
  let slot = 0;
  for (const answer of [...finished, ...live]) {
    slot = Math.max(slot, answer.anchor);
    if (answer.row) after[slot]!.push(answer);
  }

  return items.flatMap((item, i) => [
    ...(item.kind === "message" ? [item] : []),
    ...after[i]!.map(({ anchor, run, row }) => row!(anchor === i ? null : askedBefore(items, anchor, run))),
  ]);
}

/** The user's message that what is at `anchor` replies to: the last one before it of the same run. */
function askedBefore(items: ChatItem[], anchor: number, run: string | null | undefined): Message | null {
  for (let i = anchor; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === "message" && item.message.role === "user" && (item.message.run ?? null) === (run ?? null)) return item.message;
  }
  return null;
}

/** What names a message in a line: its first with something in it. It may have only files or code. */
export function requestLine({ text }: Message): string {
  return text.split("\n").map((line) => line.trim()).find(Boolean) ?? "your message";
}
