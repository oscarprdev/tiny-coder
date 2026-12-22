import { useEffect, useMemo, useState } from "react";
import { CircleCheck, CircleSlash, TriangleAlert, X } from "lucide-react";
import { stickToBottom } from "../../lib/stickToBottom";
import { buildWork, formatDuration, type StepNode, type TurnWork } from "../../lib/turns";
import { useLive } from "../../store/live";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";
import { agentNow, AgentThread, StepMeta } from "./Steps";
import { Thinking } from "./Thinking";

interface AgentDockProps {
  threadId: string;
  /** The thread's last turn, once it is saved. */
  saved: TurnWork | null;
  /** A turn is running: its sub-agents show instead. */
  live: boolean;
}

/**
 * The sub-agents of the last turn as cards above the composer, until the next message. A card
 * opens a window over the chat with that sub-agent's own thread.
 */
export function AgentDock({ threadId, saved, live }: AgentDockProps) {
  const messages = useLive((s) => (live ? s.turns[threadId]?.messages : undefined));
  const agents = useMemo(() => {
    const work = messages ? buildWork(messages) : saved;
    return (work?.blocks ?? []).flatMap((b) => (b.kind === "steps" ? b.steps : [])).filter((n) => n.step.kind === "agent");
  }, [messages, saved]);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = agents.find((n) => n.step.id === openId);

  if (agents.length === 0) return null;
  return (
    <>
      {open && <AgentWindow key={open.step.id} node={open} live={live} onClose={() => setOpenId(null)} />}
      <div className="agent-dock">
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
                onClick={() => setOpenId(id === openId ? null : id)}
              >
                <AgentIcon node={node} live={live} />
                <span className="agent-card-title">{target || "Sub-agent"}</span>
                <span className="agent-card-status">{statusText(node, live)}</span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}

/** Running, finished, failed, or cut off with its turn. */
function AgentIcon({ node: { step }, live }: { node: StepNode; live: boolean }) {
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
  return durationMs != null ? `Completed in ${formatDuration(durationMs)}` : "Completed";
}

/** A sub-agent's thread over the chat. It follows the end while the sub-agent works. */
function AgentWindow({ node, live, onClose }: { node: StepNode; live: boolean; onClose: () => void }) {
  const [stick] = useState(stickToBottom);
  const { step, startedAt } = node;
  const running = live && step.output == null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target as Element).closest(".agent-window, .agent-dock")) onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [onClose]);

  return (
    <section className="agent-window" role="dialog" aria-label={step.target || "Sub-agent"}>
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
