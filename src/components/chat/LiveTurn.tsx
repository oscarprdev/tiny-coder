import { useLayoutEffect, useMemo } from "react";
import { buildWork, type TurnWork } from "../../lib/turns";
import type { Message } from "../../lib/types";
import { useLive } from "../../store/live";
import { StreamingMarkdown } from "./Markdown";
import { WorkBlocks } from "./Steps";
import { TaskList } from "./TaskList";
import { Thinking } from "./Thinking";

const EMPTY: Message[] = [];

interface LiveTurnProps {
  threadId: string;
  /** Called when the turn shows more, to keep the end in view. */
  onGrow: () => void;
}

/**
 * The turn that is running: what the agent did so far, its checklist and what it is on now. It
 * is the only part of the chat that follows the stream, so the history stays still meanwhile.
 */
export function LiveTurn({ threadId, onGrow }: LiveTurnProps) {
  const turn = useLive((s) => s.turns[threadId]);
  const messages = turn?.messages ?? EMPTY;
  const work = useMemo(() => buildWork(messages), [messages]);

  useLayoutEffect(onGrow, [turn, onGrow]);

  // A summary run has no live turn: its divider is the whole feedback.
  if (!turn) return null;
  return (
    <div className="turn">
      {work.blocks.length > 0 && <WorkBlocks blocks={work.blocks} live />}
      {work.tasks.length > 0 && <TaskList tasks={work.tasks} live />}
      {turn.draft ? (
        <div className="message message-assistant">
          <StreamingMarkdown text={turn.draft} />
        </div>
      ) : (
        <div className="message message-activity" role="status">
          <Thinking text={turn.notice ?? doing(work)} since={turn.startedAt} />
        </div>
      )}
    </div>
  );
}

/** What the agent is on while it writes nothing. */
function doing({ blocks }: TurnWork): string {
  const running = blocks.flatMap((b) => (b.kind === "steps" ? b.steps : [])).filter((n) => n.step.output == null);
  const agents = running.filter((n) => n.step.kind === "agent").length;
  if (running.length > agents) return "Working";
  if (agents > 0) return agents === 1 ? "Running a sub-agent" : `Running ${agents} sub-agents`;
  return "Thinking";
}
