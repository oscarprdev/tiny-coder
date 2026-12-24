import { Square } from "lucide-react";
import { runState } from "../../lib/runControl";
import type { StepNode } from "../../lib/turns";
import { useAgentWindow } from "../../store/agentWindow";
import { useLive } from "../../store/live";
import { useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";
import { AgentIcon, statusText } from "./AgentCards";
import type { Fold } from "./islandTypes";

/** A sub-agent's card in the island's fan and, beside it, the Stop of a parallel run. */
export function AgentIslandCard({ node, threadId, fold }: { node: StepNode; threadId: string; fold: Fold }) {
  const { id, target, output } = node.step;
  const openAgent = useAgentWindow((s) => s.open);
  const paused = useLive((s) => runState(s.turns[id], output) === "paused");
  return (
    <>
      <button
        type="button"
        className="island-card-main"
        title={target}
        onClick={(e) => {
          fold(e.detail === 0);
          openAgent(id);
        }}
      >
        <AgentIcon node={node} live size={12} />
        <span className="island-card-title truncate">{target || "Sub-agent"}</span>
        <span className="island-card-status truncate">{paused ? "Paused" : statusText(node, true)}</span>
      </button>
      <StopRun threadId={threadId} node={node} />
    </>
  );
}

/** Stop, for a sub-agent that is a parallel run at work; nothing for any other. */
export function StopRun({ threadId, node: { step } }: { threadId: string; node: StepNode }) {
  const stopRun = useWorkspace((s) => s.stopRun);
  const state = useLive((s) => runState(s.turns[step.id], step.output));
  if (!state) return null;
  const stopping = state === "stopping";
  return (
    <IconButton
      label="Stop"
      size="sm"
      // Not `disabled`, which would drop the focus.
      aria-disabled={stopping}
      onClick={() => !stopping && void stopRun(threadId, step.id)}
    >
      {stopping ? <Spinner size={10} /> : <Square size={10} fill="currentColor" strokeWidth={0} />}
    </IconButton>
  );
}
