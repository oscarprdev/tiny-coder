import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import { useEscape } from "../../lib/useEscape";
import { useLeave } from "../../lib/useLeave";
import { useTooltip } from "./Tooltip";

export type MenuAnchor = DOMRect | { x: number; y: number };

interface MenuProps {
  anchor: MenuAnchor;
  align?: "start" | "end";
  width?: number;
  /** Extra class for a menu that needs its own look. */
  className?: string;
  /** Names it when it holds a form instead of rows. */
  formLabel?: string;
  /**
   * The most its height gets to, when what it holds changes: it opens on the side where that fits,
   * stays there and keeps to its anchor. Without it a menu is placed once.
   */
  tallest?: number;
  onClose: () => void;
  children: ReactNode;
}

/** A floating menu in a portal, so scroll containers never clip it. */
export function Menu({ anchor, align = "start", width = 220, className, formLabel, tallest, onClose, children }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: -9999, left: -9999 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const h = el.offsetHeight;
      let top: number;
      let left: number;
      if ("x" in anchor && !("width" in anchor)) {
        top = anchor.y;
        left = anchor.x;
      } else {
        const r = anchor as DOMRect;
        top = r.bottom + 4;
        left = align === "end" ? r.right - width : r.left;
        if (top + Math.max(h, tallest ?? 0) > window.innerHeight - 8) top = r.top - h - 4;
      }
      left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
      top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
      setPos((was) => (was.top === top && was.left === left ? was : { top, left }));
    };
    place();
    if (tallest === undefined) return;
    const resized = new ResizeObserver(place);
    resized.observe(el);
    return () => resized.disconnect();
  }, [anchor, align, width, tallest]);

  useLeave(ref);
  useEscape(onClose);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element;
      if (!ref.current || ref.current.contains(target)) return;
      onClose();
      // Pressing the backdrop of the dialog a menu opened from closes only the menu.
      if (target.matches(".dialog-overlay, .settings-overlay")) e.stopPropagation();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      className={`menu hover-list${className ? ` ${className}` : ""}`}
      role={formLabel ? "dialog" : "menu"}
      aria-label={formLabel}
      style={{ top: pos.top, left: pos.left, width }}
    >
      {children}
      <span className="hover-pill" aria-hidden />
    </div>,
    document.body,
  );
}

interface MenuItemProps {
  icon?: ReactNode;
  label: ReactNode;
  hint?: ReactNode;
  danger?: boolean;
  /** The current choice, which has a tick when it has no icon of its own. */
  checked?: boolean;
  disabled?: boolean;
  /** Turns the item off and says why in a tooltip. */
  disabledReason?: string;
  /** The app shortcut that does the same, shown in a tooltip beside the row. */
  shortcut?: string;
  /** An icon button shown at the row's right edge on hover. Sits beside the item, not inside it. */
  action?: ReactNode;
  onSelect: () => void;
}

export function MenuItem({ icon, label, hint, danger, checked, disabled, disabledReason, shortcut, action, onSelect }: MenuItemProps) {
  // A `disabled` button gets no pointer events, so one with a reason is only marked as off.
  const explained = Boolean(disabledReason);
  const tip = useTooltip(
    disabledReason ?? (typeof label === "string" ? label : ""),
    explained ? undefined : shortcut,
    { side: explained ? undefined : "right" },
  );
  const tipped = explained || Boolean(shortcut);
  const item = (
    <>
      <button
        type="button"
        role="menuitem"
        className={`menu-item${action ? "" : " hover-item"}${danger ? " is-danger" : ""}${checked ? " is-checked" : ""}`}
        disabled={disabled && !explained}
        aria-disabled={explained || undefined}
        onClick={() => !explained && onSelect()}
        {...(tipped ? tip.handlers : {})}
      >
        <span className="menu-item-icon">{icon ?? (checked && <Check size={14} />)}</span>
        <span className="menu-item-label">{label}</span>
        {hint ? <span className="menu-item-hint">{hint}</span> : null}
      </button>
      {tipped && tip.tooltip}
    </>
  );
  if (!action) return item;
  return (
    <div className="menu-row hover-item">
      {item}
      <span className="menu-row-action">{action}</span>
    </div>
  );
}

export function MenuSeparator() {
  return <div className="menu-separator" role="separator" />;
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="menu-label">{children}</div>;
}

/** Holds a menu's anchor; `open(e)` anchors to the clicked element or the pointer. */
export function useMenuAnchor() {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  return {
    anchor,
    openAt: (e: React.MouseEvent, at: "element" | "pointer" = "element") => {
      e.preventDefault();
      e.stopPropagation();
      setAnchor(at === "pointer" ? { x: e.clientX, y: e.clientY } : e.currentTarget.getBoundingClientRect());
    },
    close: () => setAnchor(null),
  };
}
