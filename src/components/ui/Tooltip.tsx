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
}

/**
 * Hover and keyboard-focus tooltip for icon-only controls. Spread `handlers`
 * on the trigger and render `tooltip` next to it.
 */
export function useTooltip(label: string, shortcut?: string, { over }: TooltipOptions = {}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const timer = useRef(0);

  const show = (el: HTMLElement) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setAnchor((over ? el.closest(over) ?? el : el).getBoundingClientRect()), SHOW_DELAY);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setAnchor(null);
  };

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const handlers = {
    onPointerEnter: (e: PointerEvent<HTMLElement>) => show(e.currentTarget),
    onPointerLeave: hide,
    onPointerDown: hide,
    onFocus: (e: FocusEvent<HTMLElement>) => {
      if (e.currentTarget.matches(":focus-visible")) show(e.currentTarget);
    },
    onBlur: hide,
  };

  const tooltip: ReactNode = anchor ? <Tooltip anchor={anchor} label={label} shortcut={shortcut} wide={Boolean(over)} /> : null;
  return { handlers, tooltip };
}

interface TooltipProps {
  anchor: DOMRect;
  label: string;
  shortcut?: string;
  /** Above the anchor and as wide as it. */
  wide: boolean;
}

function Tooltip({ anchor, label, shortcut, wide }: TooltipProps) {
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
    let top = anchor.bottom + 6;
    if (top + h > window.innerHeight - 8) top = anchor.top - h - 6;
    const left = Math.max(8, Math.min(anchor.left + anchor.width / 2 - w / 2, window.innerWidth - w - 8));
    setPos({ top, left });
  }, [anchor, wide]);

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
