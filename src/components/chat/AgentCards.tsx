import { CircleCheck, CirclePause, CircleSlash, Square, TriangleAlert } from "lucide-react";
import { runState } from "../../lib/runControl";
import { formatDuration, type StepNode } from "../../lib/turns";
import { useAgentWindow } from "../../store/agentWindow";
import { useLive } from "../../store/live";
import { useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";
import { agentNow } from "./Steps";

interface AgentCardsProps {
  agents: StepNode[];
  /** Their turn is running. */
  live: boolean;
  /** The thread of those that are parallel runs, which can be stopped. */
  threadId?: string;
}

/** A card per sub-agent; it opens that sub-agent's window. */
export function AgentCards({ agents, live, threadId }: AgentCardsProps) {
  return (
    <div className="agent-cards" role="group" aria-label="Sub-agents">
      {agents.map((node) => (
        <AgentCard key={node.step.id} node={node} live={live} threadId={threadId} />
      ))}
    </div>
  );
}

/** The card and, over it, the Stop of a parallel run: beside it, as a button takes no other. */
function AgentCard({ node, live, threadId }: Omit<AgentCardsProps, "agents"> & { node: StepNode }) {
  const { id, target, output } = node.step;
  const open = useAgentWindow((s) => s.openId === id);
  const toggle = useAgentWindow((s) => s.toggle);
  const state = useLive((s) => runState(s.turns[id], output));
  const stopRun = useWorkspace((s) => s.stopRun);
  const stopping = state === "stopping";
  return (
    <div className={`agent-card-slot${state ? " is-stoppable" : ""}`}>
      <button
        data-flight={id}
        type="button"
        className={`agent-card${open ? " is-active" : ""}`}
        aria-expanded={open}
        title={target}
        // The composer keeps the focus.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => toggle(id)}
      >
        <AgentIcon node={node} live={live} />
        <span className="agent-card-title">{target || "Sub-agent"}</span>
        <span className="agent-card-status">{state === "paused" ? "Paused" : statusText(node, live)}</span>
      </button>
      {state && threadId && (
        <IconButton
          label="Stop"
          size="sm"
          className="agent-card-stop"
          aria-busy={stopping || undefined}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => !stopping && void stopRun(threadId, id)}
        >
          {stopping ? <Spinner size={12} /> : <Square size={10} fill="currentColor" strokeWidth={0} />}
        </IconButton>
      )}
    </div>
  );
}

/** Running, paused, finished, failed, or cut off with its turn. */
export function AgentIcon({ node: { step }, live }: { node: StepNode; live: boolean }) {
  const paused = useLive((s) => Boolean(s.turns[step.id]?.paused));
  if (step.output == null) {
    return <span className="agent-icon">{!live ? <CircleSlash size={16} /> : paused ? <CirclePause size={16} /> : <Spinner size={16} />}</span>;
  }
  return step.isError ? (
    <span className="agent-icon is-failed">
      <TriangleAlert size={16} />
    </span>
  ) : (
    <span className="agent-icon is-done">
      <CircleCheck size={16} />
    </span>
  );
}

function statusText(node: StepNode, live: boolean): string {
  const { output, isError, durationMs } = node.step;
  if (output == null) return live ? agentNow(node) : "Not finished";
  if (isError) return output.trim() || "Failed";
  return durationMs != null ? `Sub-agent · ${formatDuration(durationMs)}` : "Sub-agent";
}
