import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MessageSquarePlus, SquarePen } from "lucide-react";
import { addReference, type ReferenceTarget } from "../../lib/references";
import type { CodeSelection } from "../../lib/types";
import { useLeave } from "../../lib/useLeave";

type Draft = Omit<CodeSelection, "id">;

interface Shown {
  x: number;
  y: number;
  draft: Draft;
}

/**
 * Calls `read` with the pointer position once the mouse button pressed now is released.
 * The selection is final only then, and one tick later in WebKit.
 */
export function onSelectionEnd(e: { button: number }, read: (x: number, y: number) => void) {
  if (e.button !== 0) return;
  document.addEventListener("mouseup", (up) => window.setTimeout(() => read(up.clientX, up.clientY), 0), { once: true });
}

/**
 * The "Add to thread" / "New thread" tooltip for selected code. Call `show` with the
 * pointer position and what was selected; render `element` anywhere.
 */
export function useSelectionTooltip() {
  const [shown, setShown] = useState<Shown | null>(null);
  const hide = useCallback(() => setShown(null), []);
  const show = useCallback((x: number, y: number, draft: Draft) => setShown({ x, y, draft }), []);

  const element = shown && (
    <SelectionTooltip
      x={shown.x}
      y={shown.y}
      onClose={hide}
      onPick={(target) => {
        hide();
        void addReference(shown.draft, target);
      }}
    />
  );
  return { show, hide, element };
}

interface SelectionTooltipProps {
  x: number;
  y: number;
  onPick: (target: ReferenceTarget) => void;
  onClose: () => void;
}

function SelectionTooltip({ x, y, onPick, onClose }: SelectionTooltipProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: -9999, left: -9999 });

  // Above the pointer, centered on it; below when the top of the window is in the way.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const top = y - h - 12 < 8 ? y + 16 : y - h - 12;
    setPos({ top, left: Math.max(8, Math.min(x - w / 2, window.innerWidth - w - 8)) });
  }, [x, y]);

  useLeave(ref);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onClose, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onClose, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return createPortal(
    // Pressing a button must not clear the selection.
    <div ref={ref} className="menu hover-list selection-tip" role="toolbar" style={pos} onMouseDown={(e) => e.preventDefault()}>
      <button type="button" className="menu-item hover-item" onClick={() => onPick("current")}>
        <span className="menu-item-icon">
          <MessageSquarePlus size={14} />
        </span>
        <span className="menu-item-label">Add to thread</span>
      </button>
      <button type="button" className="menu-item hover-item" onClick={() => onPick("new")}>
        <span className="menu-item-icon">
          <SquarePen size={14} />
        </span>
        <span className="menu-item-label">New thread</span>
      </button>
      <span className="hover-pill" aria-hidden />
    </div>,
    document.body,
  );
}
