import { create } from "zustand";
import { toAppError } from "../lib/ipc";

export interface Toast {
  id: number;
  message: string;
  /** A second, quieter line: where it happened. */
  detail?: string;
  /** Fading out; it leaves the list once the exit animation is done. */
  closing?: boolean;
}

interface ToastState {
  toasts: Toast[];
  show: (message: string, detail?: string) => void;
  dismiss: (id: number) => void;
  /** Holds every auto-dismiss, while the pointer is over the stack. */
  pause: () => void;
  resume: () => void;
}

let nextId = 1;
const MAX_TOASTS = 3;
const DURATION_MS = 5000;
/** The least a toast stays after a pause, so it does not vanish as the pointer leaves. */
const MIN_LEFT_MS = 1500;
/** Matches the exit transition of `.toast.is-closing` in app.css. */
const EXIT_MS = 300;

/** The auto-dismiss of each open toast: the time it has left and, unless paused, its timer. */
const clocks = new Map<number, { left: number; startedAt: number; timer?: number }>();
let paused = false;

export const useToasts = create<ToastState>((set, get) => {
  const start = (id: number) => {
    const clock = clocks.get(id);
    if (!clock) return;
    clock.startedAt = Date.now();
    clock.timer = window.setTimeout(() => get().dismiss(id), clock.left);
  };

  return {
    toasts: [],
    show: (message, detail) => {
      const id = nextId++;
      set((s) => ({ toasts: [...s.toasts, { id, message, detail }] }));
      clocks.set(id, { left: DURATION_MS, startedAt: 0 });
      if (!paused) start(id);
      const open = get().toasts.filter((t) => !t.closing);
      for (const oldest of open.slice(0, -MAX_TOASTS)) get().dismiss(oldest.id);
    },
    dismiss: (id) => {
      if (!get().toasts.some((t) => t.id === id && !t.closing)) return;
      window.clearTimeout(clocks.get(id)?.timer);
      clocks.delete(id);
      set((s) => ({ toasts: s.toasts.map((t) => (t.id === id ? { ...t, closing: true } : t)) }));
      window.setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), EXIT_MS);
    },
    pause: () => {
      if (paused) return;
      paused = true;
      for (const clock of clocks.values()) {
        // No timer: nothing is counting down, so there is nothing to subtract.
        if (clock.timer === undefined) continue;
        window.clearTimeout(clock.timer);
        clock.timer = undefined;
        clock.left -= Date.now() - clock.startedAt;
      }
    },
    resume: () => {
      if (!paused) return;
      paused = false;
      for (const [id, clock] of clocks) {
        clock.left = Math.max(clock.left, MIN_LEFT_MS);
        start(id);
      }
    },
  };
});

/** Shows any thrown value as a toast. */
export function reportError(e: unknown, detail?: string) {
  useToasts.getState().show(toAppError(e).message, detail);
}
