import { useEffect } from "react";
import { openLink } from "../../lib/commands";
import { useGitProject } from "../../store/git";
import { usePulls } from "../../store/pulls";
import { reportError } from "../../store/toasts";
import { HoverList } from "../ui/HoverList";
import { PullRequestIcon } from "../ui/PullRequestIcon";

/** The overview's "Pull requests": the ones opened from the folder's branch. A click opens it on GitHub. */
export function PullRequests({ rootId }: { rootId: string }) {
  const git = useGitProject(rootId);
  const load = usePulls((s) => s.load);
  const entry = usePulls((s) => s.byRoot[rootId]);
  const branch = git.overview?.branch ?? null;
  const ahead = git.overview?.ahead ?? 0;
  const hasUpstream = git.overview?.hasUpstream ?? false;

  // A new branch, or a push (which is what usually opens one), asks GitHub again.
  useEffect(() => {
    if (branch) void load(rootId, branch, true);
  }, [rootId, branch, ahead, hasUpstream, load]);
  // Coming back to the window re-reads at most once a minute.
  useEffect(() => {
    if (branch) void load(rootId, branch);
  }, [rootId, branch, git.loadedAt, load]);

  const items = entry && entry.branch === branch ? entry.items : [];
  if (items.length === 0) return null;

  return (
    <section className="overview-section" aria-label="Pull requests">
      <div className="overview-title">Pull requests</div>
      <HoverList className="overview-list">
        {items.map((pr) => (
          <button
            key={pr.number}
            type="button"
            className="overview-row hover-item"
            title={`#${pr.number} ${pr.title}`}
            onClick={() => void openLink(pr.url).catch(reportError)}
          >
            <PullRequestIcon state={pr.state} size={15} />
            <span className="truncate">{pr.title}</span>
          </button>
        ))}
      </HoverList>
    </section>
  );
}
