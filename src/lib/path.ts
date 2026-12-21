/** A path as a muted folder tail (`…/api/`) and the file name. */
export function splitPath(path: string) {
  const parts = path.split("/");
  const name = parts.pop() ?? path;
  const dir = parts.length > 2 ? `…/${parts.slice(-2).join("/")}/` : parts.length ? `${parts.join("/")}/` : "";
  return { name, dir };
}
