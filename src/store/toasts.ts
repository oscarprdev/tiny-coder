import { create } from "zustand";
import { toAppError } from "../lib/ipc";

export interface Toast {
  id: number;
  message: string;
  /** Fading out; it leaves the list once the exit animation is done. */
  closing?: boolean;
}

interface ToastState {
  toasts: Toast[];
  show: (message: string) => void;
  dismiss: (id: number) => void;
}

let nextId = 1;
/** Matches the exit animation of `.toast.is-closing` in app.css. */
const EXIT_MS = 180;

export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  show: (message) => {
    const id = nextId++;
    set((s) => ({ toasts: [...s.toasts.slice(-2), { id, message }] }));
    window.setTimeout(() => get().dismiss(id), 5000);
  },
  dismiss: (id) => {
    if (!get().toasts.some((t) => t.id === id && !t.closing)) return;
    set((s) => ({ toasts: s.toasts.map((t) => (t.id === id ? { ...t, closing: true } : t)) }));
    window.setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), EXIT_MS);
  },
}));

/** Shows any thrown value as a toast. */
export function reportError(e: unknown) {
  useToasts.getState().show(toAppError(e).message);
}
