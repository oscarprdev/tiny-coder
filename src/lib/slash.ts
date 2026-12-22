import type { Skill } from "./types";

/** Built-in commands: run at once when picked, never sent as prompt text. */
export type CommandId = "clean" | "summarize" | "usage";

export const COMMANDS: { id: CommandId; description: string }[] = [
  { id: "clean", description: "Clear this thread and start over" },
  { id: "summarize", description: "Compact the thread's context" },
  { id: "usage", description: "Show your plan's usage" },
];

export type SlashItem =
  | { kind: "command"; id: CommandId; name: string; description: string }
  | { kind: "skill"; skill: Skill; name: string; description: string };

export interface SlashSection {
  title: "Commands" | "Project" | "Global";
  items: SlashItem[];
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

/** The list's sections in order (Commands, Project, Global), filtered by the query; empty ones are left out. */
export function slashSections(skills: Skill[], query: string, commands: boolean): SlashSection[] {
  const commandItems: SlashItem[] = commands
    ? COMMANDS.map((c) => ({ kind: "command", id: c.id, name: c.id, description: c.description }))
    : [];
  const skillItems = (scope: Skill["scope"]): SlashItem[] =>
    skills
      .filter((s) => s.scope === scope)
      .map((skill) => ({ kind: "skill", skill, name: skill.name, description: skill.description }));
  const sections: SlashSection[] = [
    { title: "Commands", items: rank(commandItems, query) },
    { title: "Project", items: rank(skillItems("project"), query) },
    { title: "Global", items: rank(skillItems("global"), query) },
  ];
  return sections.filter((s) => s.items.length > 0);
}

/** The sections' rows in the order they are shown, which is the order the arrow keys walk. */
export const flattenSections = (sections: SlashSection[]): SlashItem[] => sections.flatMap((s) => s.items);
