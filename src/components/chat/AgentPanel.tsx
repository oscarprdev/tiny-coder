import { useCallback, useRef, useState, type CSSProperties } from "react";
import { ChevronsUpDown, Pause, Play } from "lucide-react";
import { byStatus } from "../../lib/agentTally";
import { runState } from "../../lib/runControl";
import { fadeClasses } from "../../lib/scrollFade";
import { stickToBottom } from "../../lib/stickToBottom";
import { formatDuration, type StepNode } from "../../lib/turns";
import { useLeave } from "../../lib/useLeave";
import { useScrollFades } from "../../lib/useScrollFade";
import { useAgentWindow } from "../../store/agentWindow";
import { useLive } from "../../store/live";
import { useWorkspace } from "../../store/workspace";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, useMenuAnchor } from "../ui/Menu";
import { TextSelectionLayer } from "../ui/TextSelectionLayer";
import { AgentIcon } from "./AgentCards";
import { StopRun } from "./AgentIslandCard";
import { RunPaused } from "./runPaused";
import { onSelectionEnd } from "./SelectionTooltip";
import { agentNow, AgentThread } from "./Steps";
import { Thinking } from "./Thinking";

/** `.agent-panel-scroll` padding. */
const PADDING_TOP = 16;
const PADDING_BOTTOM = 24;

interface AgentPanelProps {
  node: StepNode;
  /** The sub-agents of its turn. */
  agents: StepNode[];
  /** Those of the exchanges before it, the first one first. */
  earlier: StepNode[];
  /** Its turn is running. */
  live: boolean;
}

/** A sub-agent's thread, in the island. */
export function AgentPanel({ node, agents, earlier, live }: AgentPanelProps) {
  const { id } = node.step;
  // Another one comes in from the side it is on in the island's order, and pushes this one out.
  const [shown, setShown] = useState({ id, slide: 0 });
  if (shown.id !== id) {
    const choices = byStatus(agents);
    const place = (of: string) => choices.findIndex((n) => n.step.id === of);
    setShown({ id, slide: place(id) < place(shown.id) ? -1 : 1 });
  }
  return (
    <div className="agent-panel" data-slide={shown.slide !== 0 || undefined} style={{ "--slide": shown.slide } as CSSProperties}>
      <AgentTranscript key={id} node={node} earlier={earlier} live={live} />
    </div>
  );
}

/** The header's buttons: another sub-agent of the turn, and what a parallel run takes. */
export function AgentExtras({ threadId, node, agents, live }: Omit<AgentPanelProps, "earlier"> & { threadId: string }) {
  const openAgent = useAgentWindow((s) => s.open);
  const menu = useMenuAnchor();
  const { id } = node.step;
  return (
    <>
      <PauseRun key={`pause-${id}`} threadId={threadId} node={node} />
      <StopRun key={`stop-${id}`} threadId={threadId} node={node} />
      {agents.length > 1 && (
        <IconButton label="Switch sub-agent" size="sm" aria-haspopup="menu" aria-expanded={menu.anchor !== null} onClick={menu.openAt}>
          <ChevronsUpDown size={14} />
        </IconButton>
      )}
      {menu.anchor && (
        <Menu anchor={menu.anchor} width={300} className="chat-menu" onClose={menu.close}>
          {byStatus(agents).map((choice) => {
            const { target, durationMs } = choice.step;
            return (
              <MenuItem
                key={choice.step.id}
                icon={<AgentIcon node={choice} live={live} />}
                label={target || "Sub-agent"}
                hint={durationMs != null ? formatDuration(durationMs) : undefined}
                checked={choice.step.id === id}
                onSelect={() => {
                  menu.close();
                  openAgent(choice.step.id);
                }}
              />
            );
          })}
        </Menu>
      )}
    </>
  );
}

/** Pause, then Resume, for a sub-agent that is a parallel run at work. */
function PauseRun({ threadId, node: { step } }: { threadId: string; node: StepNode }) {
  const state = useLive((s) => runState(s.turns[step.id], step.output));
  const pauseRun = useWorkspace((s) => s.pauseRun);
  const [busy, setBusy] = useState(false);
  if (state !== "running" && state !== "paused") return null;
  const paused = state === "paused";
  return (
    <Button
      className="chip-btn"
      busy={busy}
      icon={paused ? <Play size={12} fill="currentColor" strokeWidth={0} /> : <Pause size={12} fill="currentColor" strokeWidth={0} />}
      onClick={() => {
        setBusy(true);
        void pauseRun(threadId, step.id, !paused).finally(() => setBusy(false));
      }}
    >
      {paused ? "Resume" : "Pause"}
    </Button>
  );
}

/** What the sub-agent did. It follows the end while the sub-agent works. */
function AgentTranscript({ node, earlier, live }: Omit<AgentPanelProps, "agents">) {
  const [stick] = useState(stickToBottom);
  const { step, startedAt } = node;
  const running = live && step.output == null;
  const paused = useLive((s) => Boolean(s.turns[step.id]?.paused));
  const scroller = useRef<HTMLDivElement>(null);
  // Stays on screen while it slides out for another sub-agent's.
  useLeave(scroller);
  const fades = useScrollFades(scroller, PADDING_BOTTOM, { top: PADDING_TOP });
  const attach = useCallback(
    (el: HTMLDivElement) => {
      scroller.current = el;
      return stick.scroller(el);
    },
    [stick],
  );
  return (
    <div className={`agent-panel-scroll ${fadeClasses(fades)}`} ref={attach} tabIndex={0}>
      <div className="agent-thread" ref={stick.content} onMouseDown={(e) => onSelectionEnd(e)}>
        {earlier.map((before) => (
          <AgentThread key={before.step.id} node={before} live={false} />
        ))}
        <RunPaused value={paused}>
          <AgentThread node={node} live={running} />
        </RunPaused>
        {running && (
          <div className="message message-activity" role="status">
            {paused ? "Paused" : <Thinking text={agentNow(node)} since={startedAt} />}
          </div>
        )}
        {!live && step.output == null && <div className="message message-activity">Not finished</div>}
        <TextSelectionLayer />
      </div>
    </div>
  );
}
