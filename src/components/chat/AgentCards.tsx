import { CircleCheck, CircleSlash, TriangleAlert } from "lucide-react";
import { formatDuration, type StepNode } from "../../lib/turns";
import { useAgentWindow } from "../../store/agentWindow";
import { Spinner } from "../ui/Spinner";
import { agentNow } from "./Steps";

/** A card per sub-agent; it opens that sub-agent's window. `live`: their turn is running. */
export function AgentCards({ agents, live }: { agents: StepNode[]; live: boolean }) {
  const openId = useAgentWindow((s) => s.openId);
  const toggle = useAgentWindow((s) => s.toggle);
  return (
    <div className="agent-cards" role="group" aria-label="Sub-agents">
      {agents.map((node) => {
        const { id, target } = node.step;
        return (
          <button
            key={id}
            data-flight={id}
            type="button"
            className={`agent-card${id === openId ? " is-active" : ""}`}
            aria-expanded={id === openId}
            title={target}
            // The composer keeps the focus.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggle(id)}
          >
            <AgentIcon node={node} live={live} />
            <span className="agent-card-title">{target || "Sub-agent"}</span>
            <span className="agent-card-status">{statusText(node, live)}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Running, finished, failed, or cut off with its turn. */
export function AgentIcon({ node: { step }, live }: { node: StepNode; live: boolean }) {
  if (step.output == null) return <span className="agent-icon">{live ? <Spinner size={16} /> : <CircleSlash size={16} />}</span>;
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
