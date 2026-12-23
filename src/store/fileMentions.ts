import { create } from "zustand";
import * as api from "../lib/commands";

/** A known answer older than this is asked for again: files come and go as the agent works. */
const FRESH_MS = 10_000;
/** `services::search` answers no more names than this at once. */
const BATCH = 100;

interface FileMentionsState {
  /** The files each name written in the chat may mean, by `mentionKey`. */
  found: Record<string, string[]>;
  ask: (rootId: string, path: string) => void;
}

export const mentionKey = (rootId: string, path: string) => `${rootId}\n${path}`;

const askedAt = new Map<string, number>();
/** The names nothing was found for, asked again once their answer is old. */
const retrying = new Set<string>();
/** The names asked for in this tick, by folder: they go out together. */
const pending = new Map<string, string[]>();

const same = (a: string[] | undefined, b: string[]) => a?.length === b.length && a.every((path, i) => path === b[i]);

export const useFileMentions = create<FileMentionsState>((set, get) => {
  const locate = async (rootId: string, names: string[]) => {
    try {
      const results = await api.locateFiles(rootId, names);
      set((s) => {
        const changed = names.flatMap((name, i) => {
          const key = mentionKey(rootId, name);
          const paths = results[i] ?? [];
          return same(s.found[key], paths) ? [] : [[key, paths] as const];
        });
        return changed.length ? { found: { ...s.found, ...Object.fromEntries(changed) } } : s;
      });
    } catch {
      // The text stays copyable, and a later look asks again.
    }
  };
  const flush = () => {
    for (const [rootId, names] of pending) {
      for (let i = 0; i < names.length; i += BATCH) void locate(rootId, names.slice(i, i + BATCH));
    }
    pending.clear();
  };
  return {
    found: {},
    ask: (rootId, path) => {
      const key = mentionKey(rootId, path);
      const now = Date.now();
      const left = (askedAt.get(key) ?? 0) + FRESH_MS - now;
      if (left > 0) {
        // The agent often names a file, writes it and names it again within seconds.
        if (get().found[key]?.length || retrying.has(key)) return;
        retrying.add(key);
        setTimeout(() => {
          retrying.delete(key);
          if (!get().found[key]?.length) get().ask(rootId, path);
        }, left);
        return;
      }
      askedAt.set(key, now);
      if (pending.size === 0) queueMicrotask(flush);
      const names = pending.get(rootId);
      if (names) names.push(path);
      else pending.set(rootId, [path]);
    },
  };
});
