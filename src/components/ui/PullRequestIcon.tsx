import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";
import type { ChecksState } from "../../lib/types";

interface PullRequestIconProps {
  /** `open`, `draft`, `merged` or `closed`. */
  state: string | null;
  size?: number;
  /** Marks the icon while the checks fail or run. */
  checks?: ChecksState | null;
  /** It can be merged: the icon turns green. */
  ready?: boolean;
}

/** The pull request icon for its state, purple once merged, with a mark for its checks. */
export function PullRequestIcon({ state, size = 14, checks, ready }: PullRequestIconProps) {
  const Icon =
    state === "merged"
      ? GitMerge
      : state === "closed"
        ? GitPullRequestClosed
        : state === "draft"
          ? GitPullRequestDraft
          : GitPullRequest;
  const icon = <Icon size={size} className={state === "merged" ? "pr-merged" : ready ? "pr-ready" : undefined} />;
  if (checks !== "failed" && checks !== "running") return icon;
  const label = checks === "failed" ? "Checks failed" : "Checks running";
  return (
    <span className="pr-icon">
      {icon}
      <span className={`pr-mark is-${checks}`} role="img" aria-label={label} title={label} />
    </span>
  );
}
