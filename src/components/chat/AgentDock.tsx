import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ChevronDown, Pause, Play, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { byStatus } from "../../lib/agentTally";
import { runState } from "../../lib/runControl";
import { fadeClasses } from "../../lib/scrollFade";
import { stickToBottom } from "../../lib/stickToBottom";
import { buildWork, earlierRuns, formatDuration, subAgents, type ChatItem, type StepNode } from "../../lib/turns";
import { useEscape } from "../../lib/useEscape";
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
import { AgentIsland } from "./AgentIsland";
import { AgentTypeBadge } from "./AgentTypeBadge";
import { RunPaused } from "./runPaused";
import { onSelectionEnd } from "./SelectionTooltip";
import { agentNow, AgentThread, StepMeta } from "./Steps";
import { Thinking } from "./Thinking";

/** `.agent-window-scroll` padding. */
const WINDOW_PADDING_TOP = 16;
const WINDOW_PADDING_BOTTOM = 24;

interface AgentDockProps {
  threadId: string;
  /** The thread's saved messages, grouped: where the sub-agents of finished turns are. */
  items: ChatItem[];
  /** A turn is running: its sub-agents show above the composer. */
  live: boolean;
  /** The messages running in parallel, each a sub-agent too. */
  runs: string[];
}

/**
 * The sub-agents of the running turn and the parallel runs in the island above the composer (once
 * over they show in their message, see `Turn`), and the window over the chat that any sub-agent
 * card opens.
 */
export function AgentDock({ threadId, items, live, runs }: AgentDockProps) {
  const turns = useLive(useShallow((s) => [...(live ? [threadId] : []), ...runs].map((id) => s.turns[id]?.messages)));
  const running = useMemo(() => turns.flatMap((messages) => (messages ? subAgents(buildWork(messages)) : [])), [turns]);
  const openId = useAgentWindow((s) => s.openId);
  const close = useAgentWindow((s) => s.close);
  const open = useMemo(() => {
    if (!openId) return null;
    /** The open sub-agent among those of one turn, with the others. */
    const among = (agents: StepNode[], live: boolean) => {
      const node = agents.find((n) => n.step.id === openId);
      return node ? { node, agents, live } : null;
    };
    const current = among(running, true);
    if (current) return current;
    for (const item of items) {
      const found = item.kind === "turn" ? among(subAgents(item.work), false) : null;
      if (found) return found;
    }
    return null;
  }, [openId, running, items]);
  /** What a run that answers another goes on from. */
  const earlier = useMemo(() => (openId ? earlierRuns(items, openId) : []), [openId, items]);

  // Changing thread closes the window.
  useEffect(() => close, [close]);
  // For when the dock itself goes, with the thread, while the window is open.
  const backdrop = useRef<HTMLDivElement>(null);
  useLeave(backdrop);

  return (
    <>
      {/* Always mounted, to fade both ways. */}
      <div ref={backdrop} className={`agent-backdrop${open ? " is-open" : ""}`} aria-hidden onClick={close} />
      {open && <AgentWindow threadId={threadId} {...open} earlier={earlier} onClose={close} />}
      {running.length > 0 && <AgentIsland agents={running} threadId={threadId} />}
    </>
  );
}

interface AgentWindowProps {
  threadId: string;
  node: StepNode;
  /** The sub-agents of its turn. */
  agents: StepNode[];
  /** Those of the exchanges before it, the first one first. */
  earlier: StepNode[];
  /** Its turn is running. */
  live: boolean;
  onClose: () => void;
}

/** A sub-agent's thread over the chat. Its title picks another of the turn's. */
function AgentWindow({ threadId, node, agents, earlier, live, onClose }: AgentWindowProps) {
  const { step } = node;
  const openWindow = useAgentWindow((s) => s.open);
  const menu = useMenuAnchor();
  const section = useRef<HTMLElement>(null);
  useLeave(section);
  useEscape(onClose);
  const choices = byStatus(agents);
  const title = step.target || "Sub-agent";

  // Another one comes in from the side it is on in the island's order, and pushes this one out.
  const [shown, setShown] = useState({ id: step.id, slide: 0 });
  if (shown.id !== step.id) {
    const place = (id: string) => choices.findIndex((n) => n.step.id === id);
    setShown({ id: step.id, slide: place(step.id) < place(shown.id) ? -1 : 1 });
  }

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      // The backdrop closes on click: closed on pointer down, the click would reach what is under it.
      const within = ".agent-window, .agent-cards, .agent-stack, .island, .agent-backdrop, .menu";
      if (!(e.target as Element).closest(within)) onClose();
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [onClose]);

  return (
    <section
      ref={section}
      className="agent-window"
      role="dialog"
      aria-label={title}
      data-morph="box"
      data-slide={shown.slide !== 0 || undefined}
      style={{ "--slide": shown.slide } as CSSProperties}
    >
      {/* Its parts are new for each sub-agent, so they move; the button is not, and keeps the focus. */}
      <header className="agent-window-head">
        <AgentIcon key={`icon-${step.id}`} node={node} live={live} />
        {choices.length > 1 ? (
          <button
            type="button"
            className="agent-window-pick"
            aria-haspopup="menu"
            aria-expanded={menu.anchor !== null}
            onClick={menu.openAt}
          >
            <span key={step.id} className="agent-window-title truncate" data-morph="title">
              {title}
            </span>
            <ChevronDown size={14} />
          </button>
        ) : (
          <span key={step.id} className="agent-window-title truncate" data-morph="title">
            {title}
          </span>
        )}
        {step.detail && <AgentTypeBadge key={`type-${step.id}`} type={step.detail} />}
        <StepMeta key={`meta-${step.id}`} node={node} running={false} type={false} />
        <div className="flex-1" />
        <PauseRun key={`pause-${step.id}`} threadId={threadId} node={node} />
        <IconButton label="Close" size="sm" onClick={onClose}>
          <X size={14} />
        </IconButton>
      </header>
      {menu.anchor && (
        <Menu anchor={menu.anchor} width={300} className="chat-menu" onClose={menu.close}>
          {choices.map((choice) => {
            const { id, target, durationMs } = choice.step;
            return (
              <MenuItem
                key={id}
                icon={<AgentIcon node={choice} live={live} />}
                label={target || "Sub-agent"}
                hint={durationMs != null ? formatDuration(durationMs) : undefined}
                checked={id === step.id}
                onSelect={() => {
                  menu.close();
                  openWindow(id);
                }}
              />
            );
          })}
        </Menu>
      )}
      <div className="agent-window-body">
        <AgentTranscript key={step.id} node={node} earlier={earlier} live={live} />
      </div>
    </section>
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
function AgentTranscript({ node, earlier, live }: { node: StepNode; earlier: StepNode[]; live: boolean }) {
  const [stick] = useState(stickToBottom);
  const { step, startedAt } = node;
  const running = live && step.output == null;
  const paused = useLive((s) => Boolean(s.turns[step.id]?.paused));
  const scroller = useRef<HTMLDivElement>(null);
  // Stays on screen while it slides out for another sub-agent's.
  useLeave(scroller);
  const fades = useScrollFades(scroller, WINDOW_PADDING_BOTTOM, { top: WINDOW_PADDING_TOP });
  const attach = useCallback(
    (el: HTMLDivElement) => {
      scroller.current = el;
      return stick.scroller(el);
    },
    [stick],
  );
  return (
    <div className={`agent-window-scroll ${fadeClasses(fades)}`} ref={attach} tabIndex={0}>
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
