import { useMemo } from "react";
import { withoutOpenQuestion, withoutQuestions } from "../../lib/questions";
import { buildWork, skillsUsed, workStatus } from "../../lib/turns";
import type { Message } from "../../lib/types";
import { useLive } from "../../store/live";
import { StreamingMarkdown } from "./Markdown";
import { SkillCards } from "./SkillCards";
import { WorkBlocks } from "./Steps";
import { TaskList } from "./TaskList";
import { Thinking } from "./Thinking";

const EMPTY: Message[] = [];

/**
 * The turn that is running: what the agent did so far, its checklist and what it is on now. It
 * is the only part of the chat that follows the stream, so the history stays still meanwhile.
 */
export function LiveTurn({ threadId }: { threadId: string }) {
  const turn = useLive((s) => s.turns[threadId]);
  const messages = turn?.messages ?? EMPTY;
  const work = useMemo(() => buildWork(messages), [messages]);
  const skills = useMemo(() => skillsUsed(work), [work]);

  // A summary run has no live turn: its divider is the whole feedback.
  if (!turn) return null;
  // Questions are the island's to show, once the turn ends. Whole blocks first: see `withoutOpenQuestion`.
  const draft = withoutOpenQuestion(withoutQuestions(turn.draft));
  return (
    <div className="turn">
      {skills.length > 0 && <SkillCards skills={skills} live />}
      {work.blocks.length > 0 && <WorkBlocks blocks={work.blocks} live />}
      {work.tasks.length > 0 && <TaskList tasks={work.tasks} live />}
      {draft ? (
        <div className="message message-assistant">
          <StreamingMarkdown text={draft} />
        </div>
      ) : (
        <div className="message message-activity" role="status">
          <Thinking text={turn.notice ?? workStatus(work)} since={turn.startedAt} />
        </div>
      )}
    </div>
  );
}
