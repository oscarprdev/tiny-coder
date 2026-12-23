/** A path as a muted folder tail (`…/api/`) and the file name. */
export function splitPath(path: string) {
  const parts = path.split("/");
  const name = parts.pop() ?? path;
  const dir = parts.length > 2 ? `…/${parts.slice(-2).join("/")}/` : parts.length ? `${parts.join("/")}/` : "";
  return { name, dir };
}

/** `path` as seen from the folder at `rootPath`; null when it is not inside it. */
export function relativePath(path: string, rootPath: string): string | null {
  let relative = path.replace(/^(\.\/)+/, "");
  if (path.startsWith("/")) {
    const root = rootPath.replace(/\/+$/, "");
    if (!path.startsWith(`${root}/`)) return null;
    relative = path.slice(root.length + 1);
  }
  return relative.split("/").some((part) => part === ".." || part === "") ? null : relative;
}
