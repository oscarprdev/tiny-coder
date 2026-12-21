import { useState } from "react";
import { useGit } from "../../store/git";
import { ConfirmDialog } from "../ui/ConfirmDialog";

/**
 * Two steps: a plain confirm, then, only if git refuses because the branch has
 * unmerged commits, a second one that says the force flag is needed.
 */
export function DeleteBranchDialog({
  projectId,
  branch,
  onClose,
}: {
  projectId: string;
  branch: string;
  onClose: () => void;
}) {
  const deleteBranch = useGit((s) => s.deleteBranch);
  const [needsForce, setNeedsForce] = useState(false);
  const [busy, setBusy] = useState(false);

  const run = async (force: boolean) => {
    setBusy(true);
    const result = await deleteBranch(projectId, branch, force);
    setBusy(false);
    if (result === "needsForce") setNeedsForce(true);
    else onClose();
  };

  if (needsForce) {
    return (
      <ConfirmDialog
        danger
        busy={busy}
        title="Force delete?"
        body={
          <>
            “{branch}” has commits that are not merged. Git needs <code>-D</code> (force) to delete it, and those
            commits can be lost.
          </>
        }
        confirmLabel="Force delete"
        onConfirm={() => void run(true)}
        onClose={onClose}
      />
    );
  }
  return (
    <ConfirmDialog
      danger
      busy={busy}
      title="Delete branch?"
      body={`Deletes the local branch “${branch}”. Threads and worktrees stay.`}
      confirmLabel="Delete"
      onConfirm={() => void run(false)}
      onClose={onClose}
    />
  );
}
