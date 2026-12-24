import { useMemo } from "react";
import { CircleCheck, CirclePause, TriangleAlert } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { byStatus, islandTally } from "../../lib/agentTally";
import { runState } from "../../lib/runControl";
import { buildWork, earlierRuns, subAgents, type ChatItem, type StepNode } from "../../lib/turns";
import { useAgentWindow } from "../../store/agentWindow";
import { useLive } from "../../store/live";
import { RollingNumber } from "../ui/RollingNumber";
import { Spinner } from "../ui/Spinner";
import { AgentIcon, statusText } from "./AgentCards";
import { AgentIslandCard, StopRun } from "./AgentIslandCard";
import { AgentExtras, AgentPanel } from "./AgentPanel";
import { AgentTypeBadge } from "./AgentTypeBadge";
import type { IslandFace, IslandItem, IslandPanel, IslandView } from "./islandTypes";
import { StepMeta } from "./Steps";

interface AgentViews {
  /** The sub-agent the user opened. */
  panel: IslandPanel | null;
  /** The island when nothing else is due under that panel. */
  bare: IslandView | null;
  /** The sub-agents at work. */
  working: IslandView | null;
  /** A card for each of them, and the one for those that do not fit. */
  cards: IslandItem[];
  more: NonNullable<IslandView["more"]>;
}

/**
 * The sub-agents of the running turn and the parallel runs (once over they show in their message,
 * see `Turn`), and the one the user opened, from the island or from any sub-agent card.
 */
export function useAgentView(
  threadId: string,
  /** The thread's saved messages, grouped: where the sub-agents of finished turns are. */
  items: ChatItem[],
  /** A turn is running. */
  live: boolean,
  /** The messages running in parallel, each a sub-agent too. */
  runs: string[],
): AgentViews {
  const turns = useLive(useShallow((s) => [...(live ? [threadId] : []), ...runs].map((id) => s.turns[id]?.messages)));
  const running = useMemo(() => turns.flatMap((messages) => (messages ? subAgents(buildWork(messages)) : [])), [turns]);
  const openId = useAgentWindow((s) => s.openId);
  const openAgent = useAgentWindow((s) => s.open);
  const close = useAgentWindow((s) => s.close);
  const found = useMemo(() => {
    if (!openId) return null;
    /** The open sub-agent among those of one turn, with the others. */
    const among = (agents: StepNode[], live: boolean) => {
      const node = agents.find((n) => n.step.id === openId);
      return node ? { node, agents, live } : null;
    };
    const current = among(running, true);
    if (current) return current;
    for (const item of items) {
      const saved = item.kind === "turn" ? among(subAgents(item.work), false) : null;
      if (saved) return saved;
    }
    return null;
  }, [openId, running, items]);
  /** What a run that answers another goes on from. */
  const earlier = useMemo(() => (openId ? earlierRuns(items, openId) : []), [openId, items]);

  // A lone one needs no chip to fan out of: its card is the chip.
  const lone = running.length === 1 ? running[0] : undefined;
  const lonePaused = useLive((s) => lone !== undefined && runState(s.turns[lone.step.id], lone.step.output) === "paused");
  const { working, failed, title, label, detail } = islandTally(running);
  // Every one still at work is paused: nothing is moving.
  const paused = useLive((s) => working > 0 && running.every((n) => n.step.output != null || s.turns[n.step.id]?.paused));

  const order = byStatus(running);
  const cards: IslandItem[] = running.map((node) => ({
    id: node.step.id,
    rank: order.indexOf(node),
    content: (fold) => <AgentIslandCard node={node} threadId={threadId} fold={fold} />,
  }));

  const more: AgentViews["more"] = (hidden, firstId, fold) => (
    <button
      type="button"
      className="island-card-more"
      onClick={(e) => {
        fold(e.detail === 0);
        openAgent(firstId);
      }}
    >
      {hidden} more
    </button>
  );

  let chip: IslandView | null = null;
  if (lone) {
    const { id, target } = lone.step;
    chip = {
      label,
      face: {
        key: id,
        icon: <AgentIcon node={lone} live size={12} />,
        title: target || "Sub-agent",
        detail: lonePaused ? "Paused" : statusText(lone, true),
      },
      hint: target,
      tall: true,
      aside: <StopRun threadId={threadId} node={lone} />,
      press: { off: false, opens: true, onClick: () => openAgent(id) },
      items: [],
    };
  } else if (running.length > 0) {
    const mark = failed > 0 ? "is-failed" : "is-done";
    const Icon = failed > 0 ? TriangleAlert : CircleCheck;
    chip = {
      label,
      face: {
        key: "agents",
        icon: paused ? (
          <CirclePause size={12} />
        ) : working > 0 ? (
          <Spinner size={12} />
        ) : (
          <span className={`agent-icon ${mark}`}>
            <Icon size={12} />
          </span>
        ),
        title,
        detail: detail.map((part, i) => (typeof part === "number" ? <RollingNumber key={i} value={part} /> : part)),
      },
      items: cards,
      more,
    };
  }

  if (!found) return { panel: null, bare: null, working: chip, cards, more };

  const { node, agents } = found;
  const { id, target, detail: type } = node.step;
  const name = target || "Sub-agent";
  const face: IslandFace = {
    key: id,
    icon: <AgentIcon node={node} live={found.live} size={14} />,
    title: name,
    detail: (
      <span className="island-meta">
        {type && <AgentTypeBadge type={type} />}
        <StepMeta node={node} running={false} type={false} />
      </span>
    ),
  };
  const panel: IslandPanel = {
    id: "agent",
    label: name,
    face,
    room: "over",
    width: 780,
    extras: <AgentExtras threadId={threadId} node={node} agents={agents} live={found.live} />,
    content: <AgentPanel node={node} agents={agents} earlier={earlier} live={found.live} />,
    onClose: close,
    byUser: true,
    outside: true,
  };
  return { panel, bare: { label: "Sub-agent", face, items: [] }, working: chip, cards, more };
}
