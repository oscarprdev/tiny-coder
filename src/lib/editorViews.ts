/** Where the caret and the scroll were in each file opened since launch. */

export interface EditorView {
  /** The caret: 1-based line and 0-based column. */
  line: number;
  column: number;
  top: number;
  left: number;
}

const views = new Map<string, EditorView>();

const keyOf = (rootId: string, path: string) => `${rootId}:${path}`;

export const readView = (rootId: string, path: string) => views.get(keyOf(rootId, path));

export const saveView = (rootId: string, path: string, view: EditorView) => void views.set(keyOf(rootId, path), view);

/** Moves or (with a null `to`) drops what was kept for a file, or for everything under a folder. */
export function moveViews(rootId: string, from: string, to: string | null) {
  const old = keyOf(rootId, from);
  for (const [key, view] of [...views]) {
    if (key !== old && !key.startsWith(`${old}/`)) continue;
    views.delete(key);
    if (to !== null) views.set(keyOf(rootId, to) + key.slice(old.length), view);
  }
}
