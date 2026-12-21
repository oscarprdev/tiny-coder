import { useEffect } from "react";
import { useGit, useGitProject } from "../../store/git";
import { useActiveThread } from "../../store/workspace";

/** Whether the thread's branch is the one checked out in its folder or worktree. */
export type BranchGate =
  | { state: "ok" }
  | { state: "checking" }
  | { state: "mismatch"; branch: string; current: string | null }
  | { state: "missing"; branch: string };

export function useBranchGate(): BranchGate {
  const thread = useActiveThread();
  const rootId = thread ? (thread.worktreeId ?? thread.projectId) : null;
  const git = useGitProject(rootId);
  const refresh = useGit((s) => s.refresh);

  useEffect(() => {
    if (rootId && !git.loadedAt) void refresh(rootId);
  }, [rootId, git.loadedAt, refresh]);

  // No branch (no git, detached HEAD) or git failed: nothing to compare.
  if (!thread?.branch || git.error) return { state: "ok" };
  const overview = git.overview;
  if (!overview) return { state: "checking" };
  if (overview.branch === thread.branch) return { state: "ok" };
  if (!overview.branches.includes(thread.branch)) return { state: "missing", branch: thread.branch };
  return { state: "mismatch", branch: thread.branch, current: overview.branch };
}
