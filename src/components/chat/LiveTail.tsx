import { useMemo } from "react";
import { buildWork, workStatus } from "../../lib/turns";
import type { Message } from "../../lib/types";
import { useLive } from "../../store/live";
import { ReplyTo } from "./ReplyTo";
import { Thinking } from "./Thinking";

const EMPTY: Message[] = [];

interface LiveTailProps {
  threadId: string;
  /** The message the turn is on. */
  asked: Message | null;
  onJump: () => void;
}

/**
 * The thread's running turn in one line, at the end of the chat while answers show below the turn
 * itself (`LiveTurn`, which stays under its message). No status role: `LiveTurn` has it.
 */
export function LiveTail({ threadId, asked, onJump }: LiveTailProps) {
  const turn = useLive((s) => s.turns[threadId]);
  const messages = turn?.messages ?? EMPTY;
  const work = useMemo(() => buildWork(messages), [messages]);

  // As in `LiveTurn`: a summary run has no live turn.
  if (!turn) return null;
  return (
    <div className="turn">
      {asked && <ReplyTo message={asked} onJump={onJump} />}
      <div className="message message-activity">
        <Thinking text={turn.notice ?? workStatus(work)} since={turn.startedAt} />
      </div>
    </div>
  );
}
