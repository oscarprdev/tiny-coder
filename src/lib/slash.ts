/**
 * The composer's lists: `/` for commands and skills, `@` for MCP servers. Their sections and order,
 * the rows the arrows walk and the recently used skills.
 */
import { tokenSpans } from "./skillTokens.ts";
import type { McpServer, Skill } from "./types";

/** Built-in commands: run at once when picked, never sent as prompt text. */
export type CommandId = "clean" | "summarize" | "usage";

export const COMMANDS: { id: CommandId; description: string }[] = [
  { id: "clean", description: "Clear this thread and start over" },
  { id: "summarize", description: "Compact the thread's context" },
  { id: "usage", description: "Show your plan's usage" },
];

export type SlashItem =
  | { kind: "command"; id: CommandId; name: string; description: string }
  | { kind: "skill"; skill: Skill; name: string; description: string }
  | { kind: "server"; server: McpServer; name: string; description: string }
  /** Opens the MCP page of Settings. */
  | { kind: "settings"; name: string; description: string };

/** The sections whose title row folds them. */
export type FoldableSection = Skill["scope"];
export type SectionId = "commands" | "recent" | "servers" | FoldableSection;

const TITLES: Record<SectionId, string> = {
  commands: "Commands",
  recent: "Recently used",
  servers: "MCP servers",
  builtin: "Built-in",
  project: "Project",
  global: "Global",
};

export const isFoldable = (id: SectionId): id is FoldableSection => id !== "commands" && id !== "recent" && id !== "servers";

export interface SlashSection {
  id: SectionId;
  title: string;
  /** Its rows are shown. */
  open: boolean;
  /** Its title row folds it now: a foldable section, while nothing is typed. */
  toggles: boolean;
  items: SlashItem[];
}

export interface SlashOptions {
  commands: boolean;
  /** Names of the skills sent before, newest first. */
  recent?: string[];
  folded?: FoldableSection[];
}

/** Names containing the query, the ones that start with it first. Case-insensitive. */
function rank<T extends { name: string }>(items: T[], query: string): T[] {
  const q = query.toLowerCase();
  if (!q) return items;
  const starts: T[] = [];
  const contains: T[] = [];
  for (const item of items) {
    const name = item.name.toLowerCase();
    if (name.startsWith(q)) starts.push(item);
    else if (name.includes(q)) contains.push(item);
  }
  return [...starts, ...contains];
}

const RECENT_SHOWN = 5;
/** More than are shown: some may not be there in another folder or with another provider. */
const RECENT_KEPT = 30;

/** The recently sent skills that the list has, newest first. */
export function recentSkills(recent: string[], skills: Skill[]): Skill[] {
  // The first of a name is the global one, the one that runs.
  return recent.flatMap((name) => skills.find((s) => s.name === name) ?? []).slice(0, RECENT_SHOWN);
}

/** The stored recents after a message that used `sent`. */
export function recordSkills(recent: string[], sent: string[]): string[] {
  return [...new Set([...sent, ...recent])].slice(0, RECENT_KEPT);
}

/** The skills a message uses, once each, in the order written. */
export function sentSkills(text: string, skills: Skill[]): string[] {
  return [...new Set(tokenSpans(text, { "/": new Set(skills.map((s) => s.name)), "@": new Set() }).map((s) => s.name))];
}

export function toggleFold(folded: FoldableSection[], id: FoldableSection): FoldableSection[] {
  return folded.includes(id) ? folded.filter((f) => f !== id) : [...folded, id];
}

const skillItem = (skill: Skill): SlashItem => ({ kind: "skill", skill, name: skill.name, description: skill.description });

/**
 * The list's sections in order (Commands, Recently used, Built-in, Project, Global), filtered by
 * the query; empty ones are left out. A query opens the folded ones, to show their matches.
 */
export function slashSections(skills: Skill[], query: string, { commands, recent = [], folded = [] }: SlashOptions): SlashSection[] {
  const commandItems: SlashItem[] = commands
    ? COMMANDS.map((c) => ({ kind: "command", id: c.id, name: c.id, description: c.description }))
    : [];
  const scoped = (scope: Skill["scope"]) => skills.filter((s) => s.scope === scope).map(skillItem);
  const items: [SectionId, SlashItem[]][] = [
    ["commands", commandItems],
    ["recent", recentSkills(recent, skills).map(skillItem)],
    ["builtin", scoped("builtin")],
    ["project", scoped("project")],
    ["global", scoped("global")],
  ];
  return items
    .map(([id, all]) => ({
      id,
      title: TITLES[id],
      open: query !== "" || !isFoldable(id) || !folded.includes(id),
      toggles: query === "" && isFoldable(id),
      items: rank(all, query),
    }))
    .filter((s) => s.items.length > 0);
}

export type SlashRow =
  | { kind: "heading"; key: string; section: FoldableSection }
  | { kind: "item"; key: string; item: SlashItem };

export const headingKey = (section: SectionId) => `heading:${section}`;

/** A row's key: a skill may be listed in several sections and scopes. */
export const itemKey = (section: SectionId, item: SlashItem) =>
  `${section}:${item.kind === "command" ? item.id : item.kind === "skill" ? `${item.skill.scope}:${item.name}` : item.name}`;

/**
 * The section to scroll into view once its fold ends: the last one the user unfolded. None
 * while a query opens them all, which must not move the list off the highlighted row.
 */
export function nextReveal(pending: FoldableSection | null, before: SlashSection[], after: SlashSection[]): FoldableSection | null {
  if (!after.some((s) => s.toggles)) return null;
  const unfolded = after.find((s) => s.open && s.toggles && before.some((b) => b.id === s.id && b.toggles && !b.open));
  return unfolded && isFoldable(unfolded.id) ? unfolded.id : pending;
}

/** The highlighted row, by what it is and the query it was found with. */
export interface Highlight {
  query: string;
  key: string;
}

/**
 * Where the highlight is now: on the row it was on, wherever rows that arrived late moved it,
 * else on the first one. `held` is what to keep, the same object while nothing changes.
 */
export function holdHighlight(rows: SlashRow[], query: string, held: Highlight | null): { index: number; held: Highlight | null } {
  const at = held?.query === query ? rows.findIndex((r) => r.key === held.key) : -1;
  if (at !== -1) return { index: at, held };
  const first = rows[0];
  return { index: 0, held: first ? { query, key: first.key } : null };
}

/** What the arrow keys walk, as shown: title rows that fold, and the rows of open sections. */
export function visibleRows(sections: SlashSection[]): SlashRow[] {
  return sections.flatMap((section) => {
    const heading: SlashRow[] =
      section.toggles && isFoldable(section.id) ? [{ kind: "heading", key: headingKey(section.id), section: section.id }] : [];
    const items: SlashRow[] = section.open
      ? section.items.map((item) => ({ kind: "item", key: itemKey(section.id, item), item }))
      : [];
    return [...heading, ...items];
  });
}

/** The connected servers, named by what is typed after `@`. */
export function serverSections(servers: McpServer[], query: string): SlashSection[] {
  const items: SlashItem[] = servers
    .filter((server) => server.state !== "disconnected")
    .map((server) => ({ kind: "server", server, name: server.id, description: server.name }));
  const found = rank(items, query);
  return found.length > 0 ? [{ id: "servers", title: TITLES.servers, open: true, toggles: false, items: found }] : [];
}

/** The last row of the `@` list, always in sight under the others. */
export const SETTINGS_ROW = {
  kind: "item",
  key: "settings",
  item: { kind: "settings", name: "MCP settings", description: "" },
} as const satisfies SlashRow;

/**
 * What the arrow keys walk in the `@` list. Nothing when what is typed finds no server: Enter then
 * sends the message, as for any other word.
 */
export function serverRows(sections: SlashSection[], query: string): SlashRow[] {
  return sections.length > 0 || query === "" ? [...visibleRows(sections), SETTINGS_ROW] : [];
}
