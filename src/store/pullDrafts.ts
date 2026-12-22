import { useCallback } from "react";
import { create } from "zustand";

interface PullDraftsState {
  text: Record<string, string>;
  /** Null forgets it. */
  set: (key: string, text: string | null) => void;
}

/** What is typed about a pull request and not sent yet, so closing a dialog loses nothing. In memory. */
const usePullDrafts = create<PullDraftsState>((set) => ({
  text: {},
  set: (key, text) =>
    set((s) => {
      const { [key]: _gone, ...rest } = s.text;
      return { text: text === null ? rest : { ...rest, [key]: text } };
    }),
}));

/** The text typed under `key`, else `saved`; and how to change it (null goes back to `saved`). */
export function useDraft(key: string, saved = ""): [text: string, set: (text: string | null) => void] {
  const text = usePullDrafts((s) => s.text[key]);
  const store = usePullDrafts((s) => s.set);
  const set = useCallback((value: string | null) => store(key, value), [key, store]);
  return [text ?? saved, set];
}

/** Drops what was typed in removed folders: their keys read `kind:rootId:…`. */
export const forgetDrafts = (rootIds: string[]) =>
  usePullDrafts.setState((s) => ({
    text: Object.fromEntries(Object.entries(s.text).filter(([key]) => !rootIds.includes(key.split(":")[1] ?? ""))),
  }));

/** Whether something was typed under any of these keys. Read once, when a form opens. */
export const hasDraft = (...keys: string[]) => keys.some((key) => usePullDrafts.getState().text[key] !== undefined);
