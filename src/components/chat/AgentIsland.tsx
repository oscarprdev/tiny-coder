import { useRef } from "react";
import { CircleCheck, CirclePause, Square, TriangleAlert } from "lucide-react";
import { byStatus, islandTally } from "../../lib/agentTally";
import { CARD_HEIGHT, COLUMN_CARD_WIDTH } from "../../lib/islandLayout";
import { runState } from "../../lib/runControl";
import type { StepNode } from "../../lib/turns";
import { useLeave } from "../../lib/useLeave";
import { openAgentFrom, useAgentWindow } from "../../store/agentWindow";
import { useLive } from "../../store/live";
import { useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { RollingNumber } from "../ui/RollingNumber";
import { Spinner } from "../ui/Spinner";
import { ActionIsland, type Fold } from "./ActionIsland";
import { AgentIcon, statusText } from "./AgentCards";

interface AgentIslandProps {
  /** The sub-agents of the running turn and the parallel runs, in the order they were launched. */
  agents: StepNode[];
  threadId: string;
}

/** The sub-agents at work, in the action island over the composer. */
export function AgentIsland({ agents, threadId }: AgentIslandProps) {
  const dock = useRef<HTMLDivElement>(null);
  useLeave(dock);
  const { working, failed, title, label, detail } = islandTally(agents);
  const order = byStatus(agents);
  // Every one still at work is paused: nothing is moving.
  const paused = useLive((s) => working > 0 && agents.every((n) => n.step.output != null || s.turns[n.step.id]?.paused));

  // A lone one needs no chip to fan out of: its card shows at once.
  const lone = agents.length === 1 ? agents[0] : undefined;
  if (lone) {
    return (
      <div ref={dock} className="agent-dock">
        <div className="island-slot">
          <div
            className="island is-solo"
            style={{ width: COLUMN_CARD_WIDTH, height: CARD_HEIGHT }}
            role="group"
            aria-label={label}
            // The composer keeps the focus.
            onMouseDown={(e) => e.preventDefault()}
          >
            <div className="island-card" data-morph="box">
              <div className="island-card-content">
                {/* Nothing to fold: it is never tucked away. */}
                <IslandCard node={lone} threadId={threadId} fold={() => {}} />
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={dock} className="agent-dock">
      <ActionIsland
        label={label}
        icon={
          paused ? (
            <CirclePause size={12} />
          ) : working > 0 ? (
            <Spinner size={12} />
          ) : failed > 0 ? (
            <span className="agent-icon is-failed">
              <TriangleAlert size={12} />
            </span>
          ) : (
            <span className="agent-icon is-done">
              <CircleCheck size={12} />
            </span>
          )
        }
        title={title}
        detail={detail.map((part, i) => (typeof part === "number" ? <RollingNumber key={i} value={part} /> : part))}
        items={agents.map((node) => ({
          id: node.step.id,
          rank: order.indexOf(node),
          content: (fold) => <IslandCard node={node} threadId={threadId} fold={fold} />,
        }))}
        more={(hidden, firstId, fold) => (
          <button
            type="button"
            className="island-card-more"
            onClick={(e) => {
              const keyboard = e.detail === 0;
              openAgentFrom(e.currentTarget.closest<HTMLElement>(".island-card"), firstId, () => fold(keyboard));
            }}
          >
            {hidden} more
          </button>
        )}
      />
    </div>
  );
}

interface IslandCardProps {
  node: StepNode;
  threadId: string;
  fold: Fold;
}

/** The card and, beside it, the Stop of a parallel run. */
function IslandCard({ node, threadId, fold }: IslandCardProps) {
  const { id, target, output } = node.step;
  const active = useAgentWindow((s) => s.openId === id);
  const stopRun = useWorkspace((s) => s.stopRun);
  const state = useLive((s) => runState(s.turns[id], output));
  const stopping = state === "stopping";
  const title = target || "Sub-agent";

  return (
    <>
      <button
        type="button"
        className="island-card-main"
        aria-expanded={active}
        title={target}
        onClick={(e) => {
          const keyboard = e.detail === 0;
          openAgentFrom(e.currentTarget.closest<HTMLElement>(".island-card"), id, () => fold(keyboard));
        }}
      >
        <AgentIcon node={node} live size={12} />
        <span className="island-card-title truncate" data-morph="title">
          {title}
        </span>
        <span className="island-card-status truncate">{state === "paused" ? "Paused" : statusText(node, true)}</span>
      </button>
      {state && (
        <IconButton
          label="Stop"
          size="sm"
          // Not `disabled`, which would drop the focus.
          aria-disabled={stopping}
          onClick={() => !stopping && void stopRun(threadId, id)}
        >
          {stopping ? <Spinner size={10} /> : <Square size={10} fill="currentColor" strokeWidth={0} />}
        </IconButton>
      )}
    </>
  );
}
