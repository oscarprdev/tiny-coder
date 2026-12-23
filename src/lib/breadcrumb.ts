/** The open file's breadcrumb: its steps and how much of them the header has room for. */

export interface Folder {
  name: string;
  /** Relative to the root of the files. */
  path: string;
}

/** Every folder, the first one and a `…`, or an icon alone. */
export type CrumbForm = "full" | "short" | "icon";

export type Crumb =
  | { kind: "folder"; folder: Folder }
  /** `…` and the folder icon: the folders they stand for. */
  | { kind: "more" | "icon"; folders: Folder[] };

export function splitCrumbs(path: string): { folders: Folder[]; name: string } {
  const parts = path.split("/");
  const name = parts.pop() ?? path;
  return { name, folders: parts.map((part, i) => ({ name: part, path: parts.slice(0, i + 1).join("/") })) };
}

/** What stands before the file name. */
export function crumbTrail(folders: Folder[], form: CrumbForm): Crumb[] {
  const [first, ...rest] = folders;
  if (!first) return [];
  if (form === "icon") return [{ kind: "icon", folders }];
  if (form === "full" || rest.length === 0) return folders.map((folder) => ({ kind: "folder", folder }));
  return [
    { kind: "folder", folder: first },
    { kind: "more", folders: rest },
  ];
}

/** The widest form that fits, given how wide the full and the short breadcrumb are. */
export function crumbForm(available: number, full: number, short: number): CrumbForm {
  if (full <= available) return "full";
  return short <= available ? "short" : "icon";
}

/** Whether an entry is the open file or one of the folders above it. */
export function isOnPath(entryPath: string, openPath: string): boolean {
  return openPath === entryPath || openPath.startsWith(`${entryPath}/`);
}
