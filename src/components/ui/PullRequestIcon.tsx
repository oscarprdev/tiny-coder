import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";

/** The pull request icon for its state: `open`, `draft`, `merged` or `closed`. */
export function PullRequestIcon({ state, size = 14 }: { state: string | null; size?: number }) {
  if (state === "merged") return <GitMerge size={size} />;
  if (state === "closed") return <GitPullRequestClosed size={size} />;
  return state === "draft" ? <GitPullRequestDraft size={size} /> : <GitPullRequest size={size} />;
}
