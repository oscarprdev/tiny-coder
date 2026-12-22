import { create } from "zustand";
import { listSkills, refreshSkills } from "../lib/commands";
import { omit } from "../lib/omit";
import type { Provider, Skill } from "../lib/types";
import { reportError } from "./toasts";

/** Mirrors `Provider::of_model` in Rust: Grok ids start with `grok:`. */
export function providerOf(model: string): Provider {
  return model.startsWith("grok:") ? "grok" : "claude";
}

const key = (rootId: string, provider: Provider) => `${rootId}:${provider}`;

interface SkillsState {
  /** The last list read per folder and provider; shown at once while a fresh one loads. */
  byKey: Record<string, Skill[]>;
  /**
   * Reads the skills from disk, with the built-in ones last known, then asks the provider's CLI
   * for those again. Called when the popover opens (no polling).
   */
  load: (rootId: string, model: string) => Promise<void>;
  /** Drops removed folders. */
  forget: (rootIds: string[]) => void;
}

/** Reads running, per key: the disk's, and apart from it the CLI's, which is slow. */
const loading = new Set<string>();
const refreshing = new Set<string>();

export const useSkills = create<SkillsState>((set) => {
  /** Stores what `read` returns, unless the same read is running; whether it did. */
  const store = async (pending: Set<string>, k: string, read: () => Promise<Skill[]>) => {
    if (pending.has(k)) return false;
    pending.add(k);
    try {
      const skills = await read();
      set((s) => ({ byKey: { ...s.byKey, [k]: skills } }));
      return true;
    } catch (e) {
      reportError(e);
      return false;
    } finally {
      pending.delete(k);
    }
  };
  return {
    byKey: {},
    forget: (rootIds) => {
      const keys = rootIds.flatMap((id) => [key(id, "claude"), key(id, "grok")]);
      set((s) => ({ byKey: omit(s.byKey, keys) }));
    },
    load: async (rootId, model) => {
      const k = key(rootId, providerOf(model));
      if (await store(loading, k, () => listSkills(rootId, model))) {
        await store(refreshing, k, () => refreshSkills(rootId, model));
      }
    },
  };
});

/** The skills the model's provider offers in a folder; undefined until the first read ends. */
export function useRootSkills(rootId: string | undefined, model: string): Skill[] | undefined {
  return useSkills((s) => (rootId ? s.byKey[key(rootId, providerOf(model))] : undefined));
}

/** The token being typed at the caret: a `/` at the start or after whitespace, up to the caret. */
export function slashToken(text: string, caret: number): { start: number; query: string } | null {
  const match = /(^|\s)\/(\S*)$/.exec(text.slice(0, caret));
  if (!match) return null;
  return { start: match.index + (match[1] ?? "").length, query: match[2] ?? "" };
}

/** Skills whose name contains the query, the ones that start with it first. Case-insensitive. */
export function filterSkills(skills: Skill[], query: string): Skill[] {
  const q = query.toLowerCase();
  if (!q) return skills;
  const starts: Skill[] = [];
  const contains: Skill[] = [];
  for (const skill of skills) {
    const name = skill.name.toLowerCase();
    if (name.startsWith(q)) starts.push(skill);
    else if (name.includes(q)) contains.push(skill);
  }
  return [...starts, ...contains];
}
