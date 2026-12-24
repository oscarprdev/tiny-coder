import { create } from "zustand";
import { MAX_REFERENCES } from "../lib/messageQueue";
import type { CodeSelection, CommentSelection } from "../lib/types";
import { useToasts } from "./toasts";

const EMPTY: CodeSelection[] = [];
const NO_COMMENTS: CommentSelection[] = [];

interface ReferencesState {
  /** Code selected for the next message, per thread. Cleared when the message is sent. */
  byThread: Record<string, CodeSelection[]>;
  /** Pull request comments for the next message, per thread. */
  comments: Record<string, CommentSelection[]>;
  /** Bumped per thread when something is put in its composer, so that one takes focus. */
  focusSeq: Record<string, number>;
  focusComposer: (threadId: string) => void;

  add: (threadId: string, selection: Omit<CodeSelection, "id">) => void;
  remove: (threadId: string, id: string) => void;
  /** Replaces a thread's references, empty to clear them. */
  set: (threadId: string, list: CodeSelection[]) => void;
  /** Adds a comment, or brings the one already there up to date. */
  addComment: (threadId: string, comment: CommentSelection) => void;
  removeComment: (threadId: string, commentId: string) => void;
  setComments: (threadId: string, list: CommentSelection[]) => void;
}

let seq = 0;

export const useReferences = create<ReferencesState>((set, get) => ({
  byThread: {},
  comments: {},
  focusSeq: {},
  focusComposer: (threadId) => set((s) => ({ focusSeq: { ...s.focusSeq, [threadId]: (s.focusSeq[threadId] ?? 0) + 1 } })),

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
    get().focusComposer(threadId);
  },
  remove: (threadId, id) =>
    set((s) => ({ byThread: { ...s.byThread, [threadId]: (s.byThread[threadId] ?? EMPTY).filter((r) => r.id !== id) } })),
  set: (threadId, list) => set((s) => ({ byThread: { ...s.byThread, [threadId]: list } })),

  addComment: (threadId, comment) => {
    const list = get().comments[threadId] ?? NO_COMMENTS;
    const known = list.some((c) => c.commentId === comment.commentId);
    if (!known && list.length >= MAX_REFERENCES) {
      useToasts.getState().show(`Up to ${MAX_REFERENCES} comments per message`);
    } else {
      const next = known ? list.map((c) => (c.commentId === comment.commentId ? comment : c)) : [...list, comment];
      set((s) => ({ comments: { ...s.comments, [threadId]: next } }));
    }
    get().focusComposer(threadId);
  },
  removeComment: (threadId, commentId) =>
    set((s) => ({
      comments: { ...s.comments, [threadId]: (s.comments[threadId] ?? NO_COMMENTS).filter((c) => c.commentId !== commentId) },
    })),
  setComments: (threadId, list) => set((s) => ({ comments: { ...s.comments, [threadId]: list } })),
}));

/** The thread's pending references; a stable empty list when there are none. */
export function useThreadReferences(threadId: string | undefined): CodeSelection[] {
  return useReferences((s) => (threadId ? (s.byThread[threadId] ?? EMPTY) : EMPTY));
}

/** The thread's pending pull request comments; a stable empty list when there are none. */
export function useThreadComments(threadId: string | undefined): CommentSelection[] {
  return useReferences((s) => (threadId ? (s.comments[threadId] ?? NO_COMMENTS) : NO_COMMENTS));
}
