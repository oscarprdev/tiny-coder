import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLeave } from "../../lib/useLeave";

const SHOW_DELAY = 420;
const WIDTH = 360;

/**
 * A card that opens under its trigger after a short hover or keyboard focus. Spread
 * `handlers` on the trigger and render `card` next to it. `onShow` runs when it opens.
 */
export function useHoverCard(content: ReactNode, onShow?: () => void) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const timer = useRef(0);

  const show = (el: HTMLElement) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setAnchor(el.getBoundingClientRect());
      onShow?.();
    }, SHOW_DELAY);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setAnchor(null);
  };

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const handlers = {
    onPointerEnter: (e: PointerEvent<HTMLElement>) => show(e.currentTarget),
    onPointerLeave: hide,
    onFocus: (e: FocusEvent<HTMLElement>) => {
      if (e.currentTarget.matches(":focus-visible")) show(e.currentTarget);
    },
    onBlur: hide,
  };

  const card = anchor ? <HoverCardView anchor={anchor}>{content}</HoverCardView> : null;
  return { handlers, card };
}

function HoverCardView({ anchor, children }: { anchor: DOMRect; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: -9999, left: -9999 });

  // Re-measure when the content grows (the details arrive after the card opens).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const h = el.offsetHeight;
      let top = anchor.bottom + 6;
      if (top + h > window.innerHeight - 8) top = Math.max(8, anchor.top - h - 6);
      const left = Math.max(8, Math.min(anchor.left, window.innerWidth - WIDTH - 8));
      setPos({ top, left });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => observer.disconnect();
  }, [anchor]);

  useLeave(ref);

  return createPortal(
    <div ref={ref} role="tooltip" className="hover-card" style={{ ...pos, width: WIDTH }}>
      {children}
    </div>,
    document.body,
  );
}
