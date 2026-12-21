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
