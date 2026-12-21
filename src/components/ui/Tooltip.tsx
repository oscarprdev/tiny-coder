import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

const SHOW_DELAY = 420;

/**
 * Hover and keyboard-focus tooltip for icon-only controls. Spread `handlers`
 * on the trigger and render `tooltip` next to it.
 */
export function useTooltip(label: string, shortcut?: string) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const timer = useRef(0);

  const show = (el: HTMLElement) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setAnchor(el.getBoundingClientRect()), SHOW_DELAY);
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

  const tooltip: ReactNode = anchor ? <Tooltip anchor={anchor} label={label} shortcut={shortcut} /> : null;
  return { handlers, tooltip };
}

function Tooltip({ anchor, label, shortcut }: { anchor: DOMRect; label: string; shortcut?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: -9999, left: -9999 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let top = anchor.bottom + 6;
    if (top + h > window.innerHeight - 8) top = anchor.top - h - 6;
    const left = Math.max(8, Math.min(anchor.left + anchor.width / 2 - w / 2, window.innerWidth - w - 8));
    setPos({ top, left });
  }, [anchor]);

  return createPortal(
    <div ref={ref} role="tooltip" className="tooltip" style={pos}>
      {label}
      {shortcut && <kbd>{shortcut}</kbd>}
    </div>,
    document.body,
  );
}
