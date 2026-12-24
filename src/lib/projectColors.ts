// The colour that tells a project apart. Pure, so it can be tested with `node --test`.

/** How many there are: `--project-1` to `--project-8` in `app.css`. */
export const PROJECT_COLORS = 8;

function slotOf(id: string): number {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % PROJECT_COLORS;
}

/**
 * The colour of each project, from 1, by its id. The oldest picks first, the one its id says or the
 * next that is free, so no two have the same while there are enough and a new one changes no other's.
 */
export function projectColors(projects: { id: string; addedAt: number }[]): Map<string, number> {
  const colors = new Map<string, number>();
  const taken = new Set<number>();
  for (const { id } of [...projects].sort((a, b) => a.addedAt - b.addedAt || (a.id < b.id ? -1 : 1))) {
    if (taken.size === PROJECT_COLORS) taken.clear();
    let slot = slotOf(id);
    while (taken.has(slot)) slot = (slot + 1) % PROJECT_COLORS;
    taken.add(slot);
    colors.set(id, slot + 1);
  }
  return colors;
}
