import { useMemo } from "react";
import { Square } from "lucide-react";
import { buildWork, skillsUsed, subAgents } from "../../lib/turns";
import type { Message } from "../../lib/types";
import { useLive } from "../../store/live";
import { useWorkspace } from "../../store/workspace";
import { Button } from "../ui/Button";
import { RunPaused } from "./runPaused";
import { SkillCards } from "./SkillCards";
import { agentNow } from "./Steps";
import { TaskList } from "./TaskList";
import { Thinking } from "./Thinking";

const EMPTY: Message[] = [];

/**
 * Under a message running in parallel: what its agent is on, and Stop. All it does is in its
 * sub-agent card and window (`AgentDock`), and its answer comes here once it is over.
 */
export function LiveRun({ threadId, run }: { threadId: string; run: string }) {
  const turn = useLive((s) => s.turns[run]);
  const stopRun = useWorkspace((s) => s.stopRun);
  const messages = turn?.messages ?? EMPTY;
  const work = useMemo(() => buildWork(messages), [messages]);
  const skills = useMemo(() => skillsUsed(work), [work]);
  if (!turn) return null;
  const agent = subAgents(work)[0];
  const task = work.tasks.find((t) => t.status === "inProgress");
  const status = turn.notice ?? (task ? task.active || task.title : agent ? agentNow(agent) : "Thinking");
  return (
    <div className="turn">
      <RunPaused value={turn.paused}>{skills.length > 0 && <SkillCards skills={skills} live />}</RunPaused>
      {work.tasks.length > 0 && <TaskList tasks={work.tasks} live={!turn.paused} />}
      <div className="live-run">
        <div className="message message-activity" role="status">
          {turn.paused ? "Paused" : <Thinking text={status} since={turn.startedAt} />}
        </div>
        <Button
          className="chip-btn"
          icon={<Square size={10} fill="currentColor" strokeWidth={0} />}
          busy={turn.stopping}
          onClick={() => void stopRun(threadId, run)}
        >
          Stop
        </Button>
      </div>
    </div>
  );
}
