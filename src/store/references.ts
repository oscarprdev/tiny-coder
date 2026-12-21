import { create } from "zustand";
import type { CodeSelection } from "../lib/types";
import { useToasts } from "./toasts";

/** Mirrors the limit Rust enforces per message. */
export const MAX_REFERENCES = 10;

const EMPTY: CodeSelection[] = [];

interface ReferencesState {
  /** Code selected for the next message, per thread. Cleared when the message is sent. */
  byThread: Record<string, CodeSelection[]>;
  /** Bumped when a reference is added, so the composer takes focus. */
  focusSeq: number;

  add: (threadId: string, selection: Omit<CodeSelection, "id">) => void;
  remove: (threadId: string, id: string) => void;
  /** Replaces a thread's references, empty to clear them. */
  set: (threadId: string, list: CodeSelection[]) => void;
}

let seq = 0;

export const useReferences = create<ReferencesState>((set, get) => ({
  byThread: {},
  focusSeq: 0,

  add: (threadId, selection) => {
    const list = get().byThread[threadId] ?? EMPTY;
    const same = list.some(
      (r) => r.path === selection.path && r.startLine === selection.startLine && r.endLine === selection.endLine && r.removed === selection.removed,
    );
    if (!same && list.length >= MAX_REFERENCES) {
      useToasts.getState().show(`Up to ${MAX_REFERENCES} references per message`);
    } else if (!same) {
      seq += 1;
      set((s) => ({ byThread: { ...s.byThread, [threadId]: [...list, { ...selection, id: `ref-${seq}` }] } }));
    }
    set((s) => ({ focusSeq: s.focusSeq + 1 }));
  },
  remove: (threadId, id) =>
    set((s) => ({ byThread: { ...s.byThread, [threadId]: (s.byThread[threadId] ?? EMPTY).filter((r) => r.id !== id) } })),
  set: (threadId, list) => set((s) => ({ byThread: { ...s.byThread, [threadId]: list } })),
}));

/** The thread's pending references; a stable empty list when there are none. */
export function useThreadReferences(threadId: string | undefined): CodeSelection[] {
  return useReferences((s) => (threadId ? (s.byThread[threadId] ?? EMPTY) : EMPTY));
}
