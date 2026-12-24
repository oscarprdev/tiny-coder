import { useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent } from "react";
import { byFinish, tallyParts } from "../../lib/agentTally";
import { formatDuration, type StepNode } from "../../lib/turns";
import { useEscape } from "../../lib/useEscape";
import { openAgentFrom, useAgentWindow } from "../../store/agentWindow";
import { RollingNumber } from "../ui/RollingNumber";
import { AgentIcon } from "./AgentCards";

/* Sizes in app.css: `.agent-card`, `.agent-stack-item`. Constants, so nothing is measured. */
const FRONT = 52;
const ROW = 36;
const GAP = 8;
/** How far each tucked card peeks above the front one, how much it shrinks, and how many show. */
const PEEK = 6;
const SHRINK = 0.05;
const PEEKS = 2;
/** Cards a fan holds; what is left is counted in a last one. */
const MAX = 5;

/** The nearest ancestor that scrolls, else the window: where a fan has to fit. */
function roomAround(element: HTMLElement) {
  const box = element.getBoundingClientRect();
  let top = 0;
  let bottom = window.innerHeight;
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (!/auto|scroll/.test(getComputedStyle(at).overflowY)) continue;
    const view = at.getBoundingClientRect();
    top = Math.max(top, view.top);
    bottom = Math.min(bottom, view.bottom);
    break;
  }
  return { above: box.top - top, below: bottom - box.bottom };
}

/**
 * The sub-agents of a finished turn as one card that says how they went, the others tucked behind
 * it until the pointer or the keyboard fans them out.
 */
export function AgentStack({ agents }: { agents: StepNode[] }) {
  const openId = useAgentWindow((s) => s.openId);
  const close = useAgentWindow((s) => s.close);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [down, setDown] = useState(false);
  const stack = useRef<HTMLDivElement>(null);
  const front = useRef<HTMLButtonElement>(null);
  const expanded = hovered || focused;

  const fold = (toFront: boolean) => {
    // The card pressed is tucked away: the keyboard stays on the one in front.
    if (toFront) front.current?.focus();
    setHovered(false);
    setFocused(false);
  };
  // An open fan closes before what is under it.
  useEscape(() => {
    const at = document.activeElement;
    fold(at !== front.current && (stack.current?.contains(at) ?? false));
  }, expanded);

  const held = byFinish(agents);
  const shown = held.slice(0, MAX);
  const more = held.length - shown.length;
  const count = shown.length + (more > 0 ? 1 : 0);
  const active = held.some((n) => n.step.id === openId);

  const failed = held.find((n) => n.step.output != null && n.step.isError);
  // The one the icon stands for: a failure, else a success, else one that was cut off.
  const face = failed ?? held.find((n) => n.step.output != null) ?? held[0];
  if (!face) return null;

  const peek = PEEK * Math.min(count, PEEKS);
  const fan = count * (ROW + GAP);

  /** Whether the fan opens downwards, decided as it opens. */
  const measure = (element: HTMLElement) => {
    if (expanded) return down;
    const { above, below } = roomAround(element);
    const next = above < fan && below > above;
    setDown(next);
    return next;
  };
  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.target.matches(":focus-visible")) return;
    measure(e.currentTarget);
    setFocused(true);
  };
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
  };
  /** The arrow towards the fan opens it again once folded. */
  const onArrow = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (expanded || !stack.current) return;
    if (e.key !== (measure(stack.current) ? "ArrowDown" : "ArrowUp")) return;
    e.preventDefault();
    setFocused(true);
  };

  /** The place of the card `depth` behind the front one, 1 the nearest. */
  const place = (depth: number): CSSProperties => {
    const step = Math.min(depth, PEEKS);
    if (!expanded) {
      return { transform: `translateY(${-PEEK * step}px) scale(${1 - SHRINK * step})`, opacity: depth > PEEKS ? 0 : 1, zIndex: count - depth + 1 };
    }
    // Held by the bottom of the front card, `ROW` high.
    const lift = down ? depth * (ROW + GAP) : -(FRONT + GAP + (depth - 1) * (ROW + GAP));
    return { transform: `translateY(${lift}px)`, zIndex: count - depth + 1 };
  };
  const item = (depth: number) => ({
    type: "button" as const,
    className: "agent-stack-item",
    style: place(depth),
    inert: !expanded,
    // The composer keeps the focus.
    onMouseDown: (e: { preventDefault: () => void }) => e.preventDefault(),
  });

  return (
    <div
      ref={stack}
      className={`agent-stack${expanded ? " is-open" : ""}`}
      role="group"
      aria-label="Sub-agents"
      style={{ marginTop: peek }}
      onPointerEnter={(e) => {
        measure(e.currentTarget);
        setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
      onFocus={onFocus}
      onBlur={onBlur}
    >
      {/* Under the pointer between the cards, so the fan stays open across its gaps. */}
      <span
        className={`agent-stack-cover${expanded && down ? " is-down" : ""}`}
        style={{ height: expanded ? fan : peek }}
        aria-hidden
      />
      <button
        ref={front}
        type="button"
        className={`agent-card${active ? " is-active" : ""}`}
        style={{ zIndex: count + 1 }}
        aria-expanded={active}
        onMouseDown={(e) => e.preventDefault()}
        onKeyDown={onArrow}
        data-morph="box"
        onClick={(e) => {
          if (active) return close();
          openAgentFrom(e.currentTarget, held[0]!.step.id, () => fold(false));
        }}
      >
        {/* It stands for all of them, so only the box grows into the window. */}
        <AgentIcon node={face} live={false} morph={false} />
        <span className="agent-card-title">Sub-agents completed</span>
        <span className="agent-card-status">
          {tallyParts(agents).map((part, i) =>
            typeof part === "number" ? <RollingNumber key={i} value={part} /> : part,
          )}
        </span>
      </button>
      {shown.map((node, i) => {
        const { id, target, durationMs } = node.step;
        return (
          <button
            key={id}
            {...item(i + 1)}
            data-morph="box"
            title={target || "Sub-agent"}
            aria-expanded={id === openId}
            onClick={(e) => {
              const keyboard = e.detail === 0;
              openAgentFrom(e.currentTarget, id, () => fold(keyboard));
            }}
          >
            <span className="agent-stack-content">
              <AgentIcon node={node} live={false} />
              <span className="agent-stack-title truncate" data-morph="title">
                {target || "Sub-agent"}
              </span>
              {durationMs != null && <span className="agent-stack-time">{formatDuration(durationMs)}</span>}
            </span>
          </button>
        );
      })}
      {more > 0 && (
        <button
          {...item(count)}
          data-morph="box"
          onClick={(e) => {
            const keyboard = e.detail === 0;
            openAgentFrom(e.currentTarget, held[MAX]!.step.id, () => fold(keyboard));
          }}
        >
          <span className="agent-stack-content">{more} more</span>
        </button>
      )}
    </div>
  );
}
