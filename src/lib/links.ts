/** What a GitHub link points at. Mirrors the shapes `services::link_info` accepts. */
export type GithubTarget =
  | { kind: "repo"; owner: string; repo: string }
  | { kind: "pull" | "issue"; owner: string; repo: string; number: number }
  | { kind: "commit"; owner: string; repo: string; sha: string };

const NAME = /^[\w.-]{1,100}$/;

export function parseGithubUrl(href: string): GithubTarget | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.port || (host !== "github.com" && host !== "www.github.com")) {
    return null;
  }
  const [owner, repo, section, id] = url.pathname.split("/").filter(Boolean);
  if (!owner || !repo || !NAME.test(owner) || !NAME.test(repo) || owner === ".." || repo === "..") return null;
  if (!section) return { kind: "repo", owner, repo };
  if ((section === "pull" || section === "issues") && id && /^\d+$/.test(id)) {
    return { kind: section === "pull" ? "pull" : "issue", owner, repo, number: Number(id) };
  }
  if (section === "commit" && id && /^[0-9a-f]{7,40}$/i.test(id)) {
    return { kind: "commit", owner, repo, sha: id.toLowerCase() };
  }
  return null;
}

export interface FileTarget {
  /** Relative to the folder the chat works in. */
  path: string;
  line: number | null;
}

/**
 * A link that names a file of the active folder: a relative path, an absolute path inside it
 * or a `file://` URL, with an optional `:line` or `#L12`. Null for anything else.
 */
export function parseFileHref(href: string, rootPath: string): FileTarget | null {
  let raw = href.trim();
  if (!raw || raw.startsWith("#")) return null;
  if (/^file:\/\//i.test(raw)) raw = raw.slice(7);
  else if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(raw)) return null;
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // keep it as written
  }
  let line: number | null = null;
  const suffix = /(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/.exec(raw);
  if (suffix) {
    line = Number(suffix[1] ?? suffix[2]);
    raw = raw.slice(0, suffix.index);
  }
  let path = raw;
  if (raw.startsWith("/")) {
    const root = rootPath.replace(/\/+$/, "");
    if (!raw.startsWith(`${root}/`)) return null;
    path = raw.slice(root.length + 1);
  } else {
    path = raw.replace(/^(\.\/)+/, "");
  }
  if (!path || path.split("/").some((part) => part === ".." || part === "")) return null;
  return { path, line };
}

/** "21m ago", "3d ago"; an absolute date after a month. Empty for a bad date. */
export function timeAgo(iso: string, now = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const seconds = Math.max(0, (now - then) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 30 * 86400) return `${Math.floor(seconds / 86400)}d ago`;
  return new Date(then).toLocaleDateString();
}
