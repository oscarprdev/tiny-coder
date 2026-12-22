import { create } from "zustand";
import { persist } from "zustand/middleware";
import { omit } from "../lib/omit";

/** The order the user dragged the sidebar into. Only ids that were moved are listed; new ones fall in by `sortBy`. */
interface OrderState {
  projects: string[];
  /** Worktree ids per project. */
  worktrees: Record<string, string[]>;
  /** Thread ids per folder (a project or a worktree). */
  threads: Record<string, string[]>;
  setProjects: (ids: string[]) => void;
  setWorktrees: (projectId: string, ids: string[]) => void;
  setThreads: (rootId: string, ids: string[]) => void;
  /** Drops a removed project and its folders. */
  forget: (projectId: string, rootIds: string[]) => void;
}

export const useOrder = create<OrderState>()(
  persist(
    (set) => ({
      projects: [],
      worktrees: {},
      threads: {},
      setProjects: (projects) => set({ projects }),
      setWorktrees: (projectId, ids) => set((s) => ({ worktrees: { ...s.worktrees, [projectId]: ids } })),
      setThreads: (rootId, ids) => set((s) => ({ threads: { ...s.threads, [rootId]: ids } })),
      forget: (projectId, rootIds) =>
        set((s) => ({
          projects: s.projects.filter((id) => id !== projectId),
          worktrees: omit(s.worktrees, [projectId]),
          threads: omit(s.threads, rootIds),
        })),
    }),
    { name: "tiny-coder:order", version: 1 },
  ),
);

/**
 * `items` in the saved order. Items the user never placed keep their own order and go first
 * (`newFirst`, for threads: a new one is on top) or last (projects, worktrees).
 */
export function sortBy<T extends { id: string }>(items: T[], saved: string[] | undefined, newFirst: boolean): T[] {
  if (!saved || saved.length === 0) return items;
  const position = new Map(saved.map((id, i) => [id, i]));
  const known = items.filter((i) => position.has(i.id)).sort((a, b) => position.get(a.id)! - position.get(b.id)!);
  const fresh = items.filter((i) => !position.has(i.id));
  return newFirst ? [...fresh, ...known] : [...known, ...fresh];
}
