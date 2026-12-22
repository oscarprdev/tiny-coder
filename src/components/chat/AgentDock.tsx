import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { stickToBottom } from "../../lib/stickToBottom";
import { buildWork, subAgents, type ChatItem, type StepNode } from "../../lib/turns";
import { useLeave } from "../../lib/useLeave";
import { useAgentWindow } from "../../store/agentWindow";
import { useLive } from "../../store/live";
import { IconButton } from "../ui/IconButton";
import { AgentCards, AgentIcon } from "./AgentCards";
import { agentNow, AgentThread, StepMeta } from "./Steps";
import { Thinking } from "./Thinking";

interface AgentDockProps {
  threadId: string;
  /** The thread's saved messages, grouped: where the sub-agents of finished turns are. */
  items: ChatItem[];
  /** A turn is running: its sub-agents show above the composer. */
  live: boolean;
}

/**
 * The sub-agents of the running turn as cards above the composer (once it is over they show in
 * its message, see `Turn`), and the window over the chat that any sub-agent card opens.
 */
export function AgentDock({ threadId, items, live }: AgentDockProps) {
  const messages = useLive((s) => (live ? s.turns[threadId]?.messages : undefined));
  const running = useMemo(() => (messages ? subAgents(buildWork(messages)) : []), [messages]);
  const openId = useAgentWindow((s) => s.openId);
  const close = useAgentWindow((s) => s.close);
  const open = useMemo(() => {
    if (!openId) return null;
    const isOpen = (n: StepNode) => n.step.id === openId;
    const current = running.find(isOpen);
    if (current) return { node: current, live: true };
    for (const item of items) {
      const node = item.kind === "turn" ? subAgents(item.work).find(isOpen) : undefined;
      if (node) return { node, live: false };
    }
    return null;
  }, [openId, running, items]);

  // Changing thread closes the window.
  useEffect(() => close, [close]);
  // For when the dock itself goes, with the thread, while the window is open.
  const backdrop = useRef<HTMLDivElement>(null);
  useLeave(backdrop);

  return (
    <>
      {/* Always mounted, to fade both ways. */}
      <div ref={backdrop} className={`agent-backdrop${open ? " is-open" : ""}`} aria-hidden onClick={close} />
      {open && <AgentWindow key={open.node.step.id} node={open.node} live={open.live} onClose={close} />}
      {running.length > 0 && (
        <div className="agent-dock">
          <AgentCards agents={running} live />
        </div>
      )}
    </>
  );
}

/** A sub-agent's thread over the chat. It follows the end while the sub-agent works. */
function AgentWindow({ node, live, onClose }: { node: StepNode; live: boolean; onClose: () => void }) {
  const [stick] = useState(stickToBottom);
  const { step, startedAt } = node;
  const running = live && step.output == null;
  const section = useRef<HTMLElement>(null);
  useLeave(section);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onPointerDown = (e: PointerEvent) => {
      // The backdrop closes on click: closed on pointer down, the click would reach what is under it.
      if (!(e.target as Element).closest(".agent-window, .agent-cards, .agent-backdrop")) onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [onClose]);

  return (
    <section ref={section} className="agent-window" role="dialog" aria-label={step.target || "Sub-agent"}>
      <header className="agent-window-head">
        <AgentIcon node={node} live={live} />
        <span className="agent-card-title">{step.target || "Sub-agent"}</span>
        <StepMeta node={node} running={false} />
        <div className="flex-1" />
        <IconButton label="Close" size="sm" onClick={onClose}>
          <X size={14} />
        </IconButton>
      </header>
      <div className="agent-window-scroll" ref={stick.scroller} tabIndex={0}>
        <div className="agent-thread" ref={stick.content}>
          <AgentThread node={node} live={running} />
          {running && (
            <div className="message message-activity" role="status">
              <Thinking text={agentNow(node)} since={startedAt} />
            </div>
          )}
          {!live && step.output == null && <div className="message message-activity">Not finished</div>}
        </div>
      </div>
    </section>
  );
}
