export interface TreeFolder<T> {
  path: string;
  name: string;
  folders: TreeFolder<T>[];
  files: T[];
}

export type TreeRow<T> =
  | { kind: "folder"; path: string; name: string; depth: number }
  | { kind: "file"; path: string; name: string; depth: number; file: T };

/** The folders of a flat list of files, by name, each with its folders before its files. */
export function buildTree<T extends { path: string }>(files: T[]): TreeFolder<T> {
  const root: TreeFolder<T> = { path: "", name: "", folders: [], files: [] };
  const known = new Map([["", root]]);
  const folderAt = (path: string): TreeFolder<T> => {
    const found = known.get(path);
    if (found) return found;
    const cut = path.lastIndexOf("/");
    const folder: TreeFolder<T> = { path, name: path.slice(cut + 1), folders: [], files: [] };
    known.set(path, folder);
    folderAt(path.slice(0, Math.max(cut, 0))).folders.push(folder);
    return folder;
  };
  for (const file of files) folderAt(file.path.slice(0, Math.max(file.path.lastIndexOf("/"), 0))).files.push(file);
  for (const folder of known.values()) {
    folder.folders.sort((a, b) => a.name.localeCompare(b.name));
    folder.files.sort((a, b) => a.path.localeCompare(b.path));
  }
  return root;
}

/** The tree as the rows it shows, without what is inside the `closed` folders. */
export function treeRows<T extends { path: string }>(folder: TreeFolder<T>, closed: Record<string, boolean> = {}, depth = 0): TreeRow<T>[] {
  return [
    ...folder.folders.flatMap((inner): TreeRow<T>[] => [
      { kind: "folder", path: inner.path, name: inner.name, depth },
      ...(closed[inner.path] ? [] : treeRows(inner, closed, depth + 1)),
    ]),
    ...folder.files.map((file): TreeRow<T> => ({
      kind: "file",
      path: file.path,
      name: file.path.slice(file.path.lastIndexOf("/") + 1),
      depth,
      file,
    })),
  ];
}
