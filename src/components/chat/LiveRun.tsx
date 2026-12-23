import { useMemo } from "react";
import { buildWork, skillsUsed, subAgents } from "../../lib/turns";
import type { Message } from "../../lib/types";
import { useLive } from "../../store/live";
import { ReplyTo } from "./ReplyTo";
import { RunPaused } from "./runPaused";
import { SkillCards } from "./SkillCards";
import { agentDoing } from "./Steps";
import { TaskList } from "./TaskList";
import { Thinking } from "./Thinking";

const EMPTY: Message[] = [];

interface LiveRunProps {
  run: string;
  /** Its message, when other things show between the two. */
  answers: Message | null;
  onJump: () => void;
}

/**
 * A message running in parallel: what its agent is on, under the message or at the end of the chat
 * once other things were answered. All it does is in its sub-agent card and window (`AgentDock`),
 * which also stop it, and its answer comes at the end once it is over.
 */
export function LiveRun({ run, answers, onJump }: LiveRunProps) {
  const turn = useLive((s) => s.turns[run]);
  const messages = turn?.messages ?? EMPTY;
  const work = useMemo(() => buildWork(messages), [messages]);
  const skills = useMemo(() => skillsUsed(work), [work]);
  if (!turn) return null;
  const agent = subAgents(work)[0];
  const task = work.tasks.find((t) => t.status === "inProgress");
  const on = task ? task.active || task.title : agent ? agentDoing(agent) : null;
  const status = turn.notice ?? (on ? `Running sub-agent · ${on}` : "Running sub-agent");
  return (
    <div className="turn">
      {answers && <ReplyTo message={answers} onJump={onJump} />}
      <RunPaused value={turn.paused}>{skills.length > 0 && <SkillCards skills={skills} live />}</RunPaused>
      {work.tasks.length > 0 && <TaskList tasks={work.tasks} live={!turn.paused} />}
      <div className="message message-activity" role="status">
        {turn.paused ? "Paused" : <Thinking text={status} since={turn.startedAt} />}
      </div>
    </div>
  );
}
