import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";

/** How far the pointer must move before a press becomes a drag, so a click stays a click. */
const THRESHOLD = 5;
const SETTLE = "transform var(--t-move) var(--ease)";

export interface Reorder {
  /** Ref for the block `id`; the whole block (a worktree with its threads) moves as one. */
  register: (id: string) => (el: HTMLElement | null) => void;
  /** Props for the handle that starts the drag (a row), none when reordering is off. */
  grab: (id: string) => { onPointerDown?: (e: ReactPointerEvent) => void };
  /** Class names for the block `id`: lifted while it is the one being dragged. */
  classes: (id: string) => string;
}

interface Slot {
  id: string;
  el: HTMLElement;
  top: number;
  height: number;
}

/**
 * Drag to reorder a list of blocks with the pointer: the block itself follows the cursor while the
 * others slide out of its way, and `onReorder` gets the new order of `ids` on release (Esc cancels).
 * Pointer events, not HTML5 drag and drop, which the Tauri webview swallows. Positions are set
 * straight on the elements (no render per move) and cleared once the new order is committed.
 */
export function useReorder(ids: string[], onReorder: (ids: string[]) => void, enabled = true): Reorder {
  const blocks = useRef(new Map<string, HTMLElement>());
  const [dragging, setDragging] = useState<string | null>(null);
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
    let active = false;
    let slots: Slot[] = [];
    let from = 0;
    let to = 0;
    let dy = 0;
    /** Space the dragged block takes in the list: its height plus the gap to its neighbour. */
    let step = 0;

    const reset = (animate: boolean) => {
      for (const { el } of slots) {
        el.style.transition = animate ? SETTLE : "none";
        el.style.transform = "";
        el.style.zIndex = "";
      }
      if (animate) {
        window.setTimeout(() => slots.forEach(({ el }) => (el.style.transition = "")), 260);
      } else {
        // Land the cleared styles without animating, then give the stylesheet back its transitions.
        void document.body.offsetHeight;
        slots.forEach(({ el }) => (el.style.transition = ""));
      }
    };

    const finish = (apply: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", onKey, true);
      document.body.classList.remove("is-reordering");
      if (!active) return;
      // The click that ends a drag is not a click on the row.
      const swallow = (ev: MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener("click", swallow, true);
      window.setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      const order = latest.current.ids.filter((x) => x !== id);
      order.splice(to, 0, id);
      const changed = apply && order.some((x, i) => x !== latest.current.ids[i]);
      // Commit the new order and clear the offsets in the same frame, so nothing jumps.
      flushSync(() => {
        setDragging(null);
        if (changed) latest.current.onReorder(order);
      });
      reset(!changed);
    };

    const place = () => {
      const dragged = slots[from];
      if (!dragged) return;
      const center = dragged.top + dy + dragged.height / 2;
      // The block lands after every other block whose middle is above its own middle.
      to = slots.filter((s, i) => i !== from && s.top + s.height / 2 < center).length;
      slots.forEach((s, i) => {
        if (i === from) return;
        const shift = i > from && i <= to ? -step : i < from && i >= to ? step : 0;
        s.el.style.transform = shift ? `translateY(${shift}px)` : "";
      });
    };

    const move = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < THRESHOLD) return;
        slots = latest.current.ids.flatMap((sid) => {
          const el = blocks.current.get(sid);
          if (!el) return [];
          const r = el.getBoundingClientRect();
          return [{ id: sid, el, top: r.top, height: r.height }];
        });
        from = slots.findIndex((s) => s.id === id);
        const mine = slots[from];
        if (!mine) return finish(false);
        to = from;
        const next = slots[from + 1] ?? null;
        const prev = slots[from - 1] ?? null;
        const gap = next ? next.top - (mine.top + mine.height) : prev ? mine.top - (prev.top + prev.height) : 0;
        step = mine.height + Math.max(0, gap);
        active = true;
        document.body.classList.add("is-reordering");
        for (const s of slots) {
          s.el.style.transition = s.id === id ? "none" : SETTLE;
        }
        mine.el.style.zIndex = "5";
        setDragging(id);
      }
      // Follow the pointer, but stay inside the list.
      const first = slots[0];
      const last = slots[slots.length - 1];
      const me = slots[from];
      if (!first || !last || !me) return;
      dy = Math.min(Math.max(ev.clientY - startY, first.top - me.top), last.top + last.height - (me.top + me.height));
      me.el.style.transform = `translateY(${dy}px)`;
      place();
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

  return {
    register: (id) => (el) => {
      if (el) blocks.current.set(id, el);
      else blocks.current.delete(id);
    },
    grab,
    classes: (id) => (dragging === id ? " is-dragging" : ""),
  };
}
