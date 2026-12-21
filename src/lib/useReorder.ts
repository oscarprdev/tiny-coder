import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

/** How far the pointer must move before a press becomes a drag, so a click stays a click. */
const THRESHOLD = 5;

export interface Reorder {
  /** Ref for the block `id`; the whole block (a worktree with its threads) moves as one. */
  register: (id: string) => (el: HTMLElement | null) => void;
  /** Props for the handle that starts the drag (a row), none when reordering is off. */
  grab: (id: string) => { onPointerDown?: (e: ReactPointerEvent) => void };
  /** Class names for the block `id`: being dragged, or the drop line above or below it. */
  classes: (id: string) => string;
}

/**
 * Drag to reorder a list of blocks with the pointer: a ghost follows the cursor, a line shows
 * where the block lands, and `onReorder` gets the new order of `ids` on release (Esc cancels).
 * Pointer events, not HTML5 drag and drop, which the Tauri webview swallows.
 */
export function useReorder(ids: string[], onReorder: (ids: string[]) => void, enabled = true): Reorder {
  const blocks = useRef(new Map<string, HTMLElement>());
  const [drag, setDrag] = useState<{ id: string; before: string | null } | null>(null);
  // The window listeners outlive a render; they read the latest list through this.
  const latest = useRef({ ids, onReorder });
  latest.current = { ids, onReorder };

  const grab = (id: string) => {
    if (!enabled || ids.length < 2) return {};
    return {
      onPointerDown: (e: ReactPointerEvent) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest("button, input, textarea, a")) return;
        start(id, e.clientX, e.clientY);
      },
    };
  };

  const start = (id: string, startX: number, startY: number) => {
    const label = blocks.current.get(id)?.querySelector(".row-label")?.textContent ?? "";
    let active = false;
    let before: string | null = null;
    let ghost: HTMLElement | null = null;

    const finish = (apply: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", onKey, true);
      document.body.classList.remove("is-reordering");
      ghost?.remove();
      setDrag(null);
      if (!active) return;
      // The click that ends a drag is not a click on the row.
      const swallow = (ev: MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener("click", swallow, true);
      window.setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      if (!apply) return;
      const order = latest.current.ids.filter((x) => x !== id);
      order.splice(before === null ? order.length : order.indexOf(before), 0, id);
      if (order.some((x, i) => x !== latest.current.ids[i])) latest.current.onReorder(order);
    };

    const move = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < THRESHOLD) return;
        active = true;
        document.body.classList.add("is-reordering");
        ghost = document.createElement("div");
        ghost.className = "reorder-ghost";
        ghost.textContent = label;
        document.body.appendChild(ghost);
        setDrag({ id, before: null });
      }
      if (ghost) ghost.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 8}px)`;
      // The block goes before the first other block whose middle is below the pointer.
      let next: string | null = null;
      for (const other of latest.current.ids) {
        if (other === id) continue;
        const rect = blocks.current.get(other)?.getBoundingClientRect();
        if (rect && ev.clientY < rect.top + rect.height / 2) {
          next = other;
          break;
        }
      }
      if (next !== before) {
        before = next;
        setDrag({ id, before });
      }
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.stopPropagation();
      finish(false);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", onKey, true);
  };

  const lastOther = drag ? [...ids].reverse().find((x) => x !== drag.id) : undefined;
  return {
    register: (id) => (el) => {
      if (el) blocks.current.set(id, el);
      else blocks.current.delete(id);
    },
    grab,
    classes: (id) => {
      if (!drag) return "";
      if (id === drag.id) return " is-dragging";
      if (drag.before === id) return " is-drop-before";
      if (drag.before === null && id === lastOther) return " is-drop-after";
      return "";
    },
  };
}
