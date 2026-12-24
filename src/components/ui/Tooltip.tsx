import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLeave } from "../../lib/useLeave";

const SHOW_DELAY = 420;

interface TooltipOptions {
  /**
   * CSS selector of an ancestor of the trigger. The tooltip then sits above that
   * element, outside it and as wide as it, instead of centered below the trigger.
   */
  over?: string;
  /** Beside the trigger, so it does not cover the next item of a menu. */
  side?: "right";
  /** A press leaves it, for a label that then says what the press did ("Copied"). */
  keepOnPress?: boolean;
}

/**
 * Hover and keyboard-focus tooltip for icon-only controls. Spread `handlers`
 * on the trigger and render `tooltip` next to it. `open` shows it at once.
 */
export function useTooltip(label: string, shortcut?: string, { over, side, keepOnPress }: TooltipOptions = {}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const timer = useRef(0);

  const open = (el: HTMLElement) => {
    window.clearTimeout(timer.current);
    setAnchor((over ? el.closest(over) ?? el : el).getBoundingClientRect());
  };
  const show = (el: HTMLElement) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => open(el), SHOW_DELAY);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setAnchor(null);
  };

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const handlers = {
    onPointerEnter: (e: PointerEvent<HTMLElement>) => show(e.currentTarget),
    onPointerLeave: hide,
    onPointerDown: keepOnPress ? undefined : hide,
    onFocus: (e: FocusEvent<HTMLElement>) => {
      if (e.currentTarget.matches(":focus-visible")) show(e.currentTarget);
    },
    onBlur: hide,
  };

  const tooltip: ReactNode = anchor ? (
    <Tooltip anchor={anchor} label={label} shortcut={shortcut} wide={Boolean(over)} side={side} />
  ) : null;
  return { handlers, tooltip, open, show, hide };
}

/** Whether what `el` says is cut: itself, or the part of it that truncates. */
function isCut(el: HTMLElement): boolean {
  const text = el.matches(".truncate") ? el : el.querySelector(".truncate");
  return text !== null && text.scrollWidth > text.clientWidth;
}

/** `useTooltip` for text that may be cut, shown only while it is. */
export function useCutTooltip(label: string) {
  const { handlers, tooltip } = useTooltip(label);
  return {
    handlers: {
      ...handlers,
      onPointerEnter: (e: PointerEvent<HTMLElement>) => isCut(e.currentTarget) && handlers.onPointerEnter(e),
      onFocus: (e: FocusEvent<HTMLElement>) => isCut(e.currentTarget) && handlers.onFocus(e),
    },
    tooltip,
  };
}

interface TooltipProps {
  anchor: DOMRect;
  label: string;
  shortcut?: string;
  /** Above the anchor and as wide as it. */
  wide: boolean;
  side?: "right";
}

function Tooltip({ anchor, label, shortcut, wide, side }: TooltipProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: -9999, left: -9999 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (wide) {
      setPos({ top: Math.max(8, anchor.top - h - 8), left: anchor.left });
      return;
    }
    if (side === "right") {
      // Past the menu's own padding; on the left when the window ends first.
      const right = anchor.right + 10;
      const left = right + w > window.innerWidth - 8 ? anchor.left - w - 10 : right;
      setPos({ top: anchor.top + (anchor.height - h) / 2, left: Math.max(8, left) });
      return;
    }
    let top = anchor.bottom + 6;
    if (top + h > window.innerHeight - 8) top = anchor.top - h - 6;
    const left = Math.max(8, Math.min(anchor.left + anchor.width / 2 - w / 2, window.innerWidth - w - 8));
    setPos({ top, left });
    // A label that changes while it shows changes its width.
  }, [anchor, label, wide, side]);

  useLeave(ref);

  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      className={`tooltip${wide ? " is-wide" : ""}`}
      style={wide ? { ...pos, width: anchor.width } : pos}
    >
      {label}
      {shortcut && <kbd>{shortcut}</kbd>}
    </div>,
    document.body,
  );
}
