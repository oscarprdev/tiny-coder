import { useState } from "react";
import type { Worktree } from "../../lib/types";
import { isWorking, useWorkspace } from "../../store/workspace";
import { ConfirmDialog } from "../ui/ConfirmDialog";

/**
 * Two steps: a plain confirm, then, only if git refuses because the worktree
 * has uncommitted work, a second one that says `--force` is needed.
 */
export function RemoveWorktreeDialog({ worktree, onClose }: { worktree: Worktree; onClose: () => void }) {
  const removeWorktree = useWorkspace((s) => s.removeWorktree);
  const threadCount = useWorkspace((s) => s.threads.filter((t) => t.worktreeId === worktree.id).length);
  const working = useWorkspace((s) => s.threads.some((t) => t.worktreeId === worktree.id && isWorking(s, t.id)));
  const [needsForce, setNeedsForce] = useState(false);
  const [busy, setBusy] = useState(false);

  const run = async (force: boolean) => {
    setBusy(true);
    const result = await removeWorktree(worktree.id, force);
    setBusy(false);
    if (result === "needsForce") setNeedsForce(true);
    else onClose();
  };

  if (needsForce) {
    return (
      <ConfirmDialog
        danger
        busy={busy}
        title="Force remove?"
        body={
          <>
            “{worktree.name}” has uncommitted or untracked files. Git needs <code>--force</code> to remove it, and those
            changes will be lost.
          </>
        }
        confirmLabel="Force remove"
        onConfirm={() => void run(true)}
        onClose={onClose}
      />
    );
  }
  return (
    <ConfirmDialog
      danger
      busy={busy}
      title="Remove worktree?"
      body={`Deletes the folder for “${worktree.name}” and its ${threadCount === 1 ? "thread" : `${threadCount} threads`}. The branch stays.${working ? " The agent working in it stops." : ""}`}
      confirmLabel="Remove"
      onConfirm={() => void run(false)}
      onClose={onClose}
    />
  );
}
