import { fileKind } from "./fileKind.ts";
import type { FileTarget } from "./links";
import { relativePath } from "./path.ts";

/** `:12`, `:12:3`, `:12-18` or `#L12`: the first line is the one to open. */
const POSITION = /(?::(\d+)(?::\d+|-\d+)?|#L(\d+)(?:-L?\d+)?)$/;
/** What a command, a glob or a URL has and a file's path hardly ever does. */
const NOT_IN_PATHS = /[\s*?|<>$;&"'`=,{}\\!^#:]/;
const EXTENSION = /\.[a-z][\w-]*$/i;

/**
 * Inline code that could name a file of the folder. Only the shape: `Node.js` passes too, so
 * whether there is such a file is for the project to say (`store/fileMentions.ts`).
 */
export function fileMention(text: string, rootPath: string): FileTarget | null {
  const position = POSITION.exec(text);
  const written = position ? text.slice(0, position.index) : text;
  if (NOT_IN_PATHS.test(written) || written.startsWith("~")) return null;
  const path = relativePath(written, rootPath);
  if (!path) return null;
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (!EXTENSION.test(name) && fileKind(name) === "unknown") return null;
  return { path, line: position ? Number(position[1] ?? position[2]) : null };
}
