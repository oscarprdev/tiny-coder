import { memo, useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import { formatClock, formatDuration, skillsUsed, subAgents, type TurnItem } from "../../lib/turns";
import type { Message } from "../../lib/types";
import { Collapse } from "../ui/Collapse";
import { AgentCards } from "./AgentCards";
import { AgentStack } from "./AgentStack";
import { CopyButton } from "./CopyButton";
import { Markdown } from "./Markdown";
import { SkillCards } from "./SkillCards";
import { WorkBlocks } from "./Steps";
import { TaskList } from "./TaskList";
import { TurnActions } from "./TurnActions";

/**
 * One finished turn of the agent: its skills, its work folded under "Worked for 57s", its
 * answer, its sub-agents and when it finished. The turn that is still running is `LiveTurn`.
 * `thread`: the thread's messages, for the last turn only, which offers Commit and Push.
 */
export const Turn = memo(function Turn({ item, thread }: { item: TurnItem; thread: Message[] | null }) {
  const [open, setOpen] = useState(false);
  const { blocks, tasks } = item.work;
  const agents = useMemo(() => subAgents(item.work), [item.work]);
  const skills = useMemo(() => skillsUsed(item.work), [item.work]);
  const footer = item.final && <TurnFooter text={item.final.text} time={item.endedAt} />;
  return (
    <div className="turn">
      {skills.length > 0 && <SkillCards skills={skills} live={false} />}
      {(blocks.length > 0 || tasks.length > 0) && (
        <div className="work-log">
          <button type="button" className="fold-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <span>{item.durationMs != null ? `Worked for ${formatDuration(item.durationMs)}` : "Worked"}</span>
            <ChevronRight size={14} className="fold-chevron" />
          </button>
          <Collapse open={open}>
            <div className="work-blocks">
              {blocks.length > 0 && <WorkBlocks blocks={blocks} live={false} />}
              {tasks.length > 0 && <TaskList tasks={tasks} live={false} />}
            </div>
          </Collapse>
        </div>
      )}
      {item.final && (
        <div className="message message-assistant">
          <Markdown text={item.final.text} />
        </div>
      )}
      {item.notes.map((note) => (
        <div key={note.id} className="message message-activity">
          {note.text}
        </div>
      ))}
      {agents.length > 1 ? (
        <AgentStack agents={agents} live={false} />
      ) : (
        agents.length === 1 && <AgentCards agents={agents} live={false} />
      )}
      {thread ? <TurnActions messages={thread} footer={footer} /> : footer}
    </div>
  );
});

/** Under a finished answer: copy it, and when the turn ended. */
function TurnFooter({ text, time }: { text: string; time: number }) {
  return (
    <div className="turn-footer">
      <CopyButton text={text} label="Copy reply" />
      <span>{formatClock(time)}</span>
    </div>
  );
}
