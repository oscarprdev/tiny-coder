import type { ReactNode } from "react";
import { CircleCheck, CircleDot, CodeXml, GitBranch, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, User } from "lucide-react";
import { parseGithubUrl, timeAgo, type GithubTarget } from "../../lib/links";
import type { LinkInfo } from "../../lib/types";
import { useLinks } from "../../store/links";
import { useHoverCard } from "../ui/HoverCard";

/** A link in a reply. Clicking never navigates; hovering explains where it goes. */
export function Link({ href, children }: { href?: string; children?: ReactNode }) {
  if (!href) return <span className="md-link">{children}</span>;
  const github = parseGithubUrl(href);
  return github ? (
    <GithubLink href={href} target={github}>
      {children}
    </GithubLink>
  ) : (
    <PlainLink href={href}>{children}</PlainLink>
  );
}

function PlainLink({ href, children }: { href: string; children?: ReactNode }) {
  let host = href;
  let path = "";
  try {
    const url = new URL(href);
    host = url.host || url.protocol;
    path = `${url.pathname === "/" ? "" : url.pathname}${url.search}`;
  } catch {
    // Not an absolute URL: show it as written.
  }
  const { handlers, card } = useHoverCard(
    <>
      <div className="link-card-title">{host}</div>
      {path && <div className="link-card-desc text-3">{path}</div>}
    </>,
  );
  return (
    <>
      <span className="md-link" tabIndex={0} {...handlers}>
        {children}
      </span>
      {card}
    </>
  );
}

function shortRef(t: GithubTarget): string {
  const repo = `${t.owner}/${t.repo}`;
  if (t.kind === "pull" || t.kind === "issue") return `${repo}#${t.number}`;
  if (t.kind === "commit") return `${repo}@${t.sha.slice(0, 7)}`;
  return repo;
}

/** The chip text: what the URL says until the details are known, then number and title. */
function chipLabel(t: GithubTarget, info: LinkInfo | undefined): string {
  if (!info?.title) return shortRef(t);
  if (t.kind === "pull" || t.kind === "issue") return `#${t.number} · ${info.title}`;
  if (t.kind === "commit") return `${t.sha.slice(0, 7)} · ${info.title}`;
  return shortRef(t);
}

function isUrlText(children: ReactNode, href: string) {
  const text = Array.isArray(children) ? children.join("") : children;
  return typeof text === "string" && text.replace(/\/$/, "") === href.replace(/\/$/, "");
}

function GithubLink({ href, target, children }: { href: string; target: GithubTarget; children?: ReactNode }) {
  const info = useLinks((s) => s.info[href]);
  const load = useLinks((s) => s.load);
  const { handlers, card } = useHoverCard(<GithubCard target={target} info={info} />, () => void load(href));
  return (
    <>
      <span className="md-link link-chip" tabIndex={0} {...handlers}>
        <GithubMark size={13} />
        {isUrlText(children, href) ? chipLabel(target, info) : children}
      </span>
      {card}
    </>
  );
}

const STATE_LABEL: Record<string, string> = { open: "Open", closed: "Closed", merged: "Merged", draft: "Draft" };

function StateIcon({ info }: { info: LinkInfo }) {
  if (info.kind === "pull") {
    if (info.state === "merged") return <GitMerge size={14} />;
    if (info.state === "closed") return <GitPullRequestClosed size={14} />;
    return info.state === "draft" ? <GitPullRequestDraft size={14} /> : <GitPullRequest size={14} />;
  }
  return info.state === "closed" ? <CircleCheck size={14} /> : <CircleDot size={14} />;
}

function Row({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="link-card-row">
      <span className="link-card-icon">{icon}</span>
      <span className="truncate">{children}</span>
    </div>
  );
}

function GithubCard({ target, info }: { target: GithubTarget; info: LinkInfo | undefined }) {
  const ref = info?.kind === "commit" ? `${info.repo}@${info.sha}` : shortRef(target);
  const updated = info?.updatedAt ? timeAgo(info.updatedAt) : "";
  const hasStats = info?.additions != null && info.deletions != null;
  const authorWord = info?.kind === "repo" ? "owner" : "author";
  const showRows = info && (info.state || info.author || info.head || hasStats);

  return (
    <>
      <div className="link-card-title">{info?.title || ref}</div>
      <div className="link-card-meta">
        <GithubMark size={14} />
        <span>{ref}</span>
        {updated && <span className="text-3">Updated {updated}</span>}
      </div>
      {info?.description && <p className="link-card-desc">{info.description}</p>}
      {showRows && (
        <>
          <div className="link-card-sep" />
          {info.state && (
            <Row icon={<StateIcon info={info} />}>{STATE_LABEL[info.state] ?? info.state}</Row>
          )}
          {info.author && (
            <Row icon={<User size={14} />}>
              {info.author} <span className="text-2">{authorWord}</span>
            </Row>
          )}
          {info.head && info.base && (
            <Row icon={<GitBranch size={14} />}>
              {info.head} <span className="text-2">into {info.base}</span>
            </Row>
          )}
          {hasStats && (
            <Row icon={<CodeXml size={14} />}>
              <span className="add">+{info.additions}</span> <span className="del">−{info.deletions}</span>
              {info.changedFiles != null && (
                <span className="text-2"> in {info.changedFiles} {info.changedFiles === 1 ? "file" : "files"}</span>
              )}
            </Row>
          )}
        </>
      )}
    </>
  );
}

/** The GitHub mark; lucide ships no brand icons. */
function GithubMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden className="github-mark">
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  );
}
