import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";
import type { ChecksState } from "../../lib/types";

interface PullRequestIconProps {
  /** `open`, `draft`, `merged` or `closed`. */
  state: string | null;
  size?: number;
  /** Marks the icon while the checks fail or run. */
  checks?: ChecksState | null;
}

/** The pull request icon for its state, with a mark for its checks. */
export function PullRequestIcon({ state, size = 14, checks }: PullRequestIconProps) {
  const Icon =
    state === "merged"
      ? GitMerge
      : state === "closed"
        ? GitPullRequestClosed
        : state === "draft"
          ? GitPullRequestDraft
          : GitPullRequest;
  if (checks !== "failed" && checks !== "running") return <Icon size={size} />;
  const label = checks === "failed" ? "Checks failed" : "Checks running";
  return (
    <span className="pr-icon">
      <Icon size={size} />
      <span className={`pr-mark is-${checks}`} role="img" aria-label={label} title={label} />
    </span>
  );
}
