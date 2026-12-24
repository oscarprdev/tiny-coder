import { CircleCheck, CirclePause, CircleSlash, TriangleAlert } from "lucide-react";
import { formatDuration, type StepNode } from "../../lib/turns";
import { useAgentWindow } from "../../store/agentWindow";
import { useLive } from "../../store/live";
import { Spinner } from "../ui/Spinner";
import { agentNow } from "./Steps";

/** A card per sub-agent of a finished turn; it opens that sub-agent in the island. */
export function AgentCards({ agents }: { agents: StepNode[] }) {
  const openId = useAgentWindow((s) => s.openId);
  const toggle = useAgentWindow((s) => s.toggle);
  return (
    <div className="agent-cards" role="group" aria-label="Sub-agents">
      {agents.map((node) => {
        const { id, target } = node.step;
        return (
          <button
            key={id}
            type="button"
            className={`agent-card${id === openId ? " is-active" : ""}`}
            aria-expanded={id === openId}
            title={target}
            // The composer keeps the focus.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggle(id)}
          >
            <AgentIcon node={node} live={false} />
            <span className="agent-card-title">
              {target || "Sub-agent"}
            </span>
            <span className="agent-card-status">{statusText(node, false)}</span>
          </button>
        );
      })}
    </div>
  );
}

interface AgentIconProps {
  node: StepNode;
  /** Its turn is running. */
  live: boolean;
  size?: number;
}

/** Running, paused, finished, failed, or cut off with its turn. */
export function AgentIcon({ node: { step }, live, size = 16 }: AgentIconProps) {
  const paused = useLive((s) => Boolean(s.turns[step.id]?.paused));
  if (step.output == null) {
    return (
      <span className="agent-icon">
        {!live ? <CircleSlash size={size} /> : paused ? <CirclePause size={size} /> : <Spinner size={size} />}
      </span>
    );
  }
  const Icon = step.isError ? TriangleAlert : CircleCheck;
  return (
    <span className={`agent-icon ${step.isError ? "is-failed" : "is-done"}`}>
      <Icon size={size} />
    </span>
  );
}

/** What it is doing, or how it ended. */
export function statusText(node: StepNode, live: boolean): string {
  const { output, isError, durationMs } = node.step;
  if (output == null) return live ? agentNow(node) : "Not finished";
  if (isError) return output.trim() || "Failed";
  return durationMs != null ? `Sub-agent · ${formatDuration(durationMs)}` : "Sub-agent";
}
