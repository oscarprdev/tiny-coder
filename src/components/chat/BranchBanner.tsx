import { useState } from "react";
import { GitBranch } from "lucide-react";
import { useGit } from "../../store/git";
import { useActiveThread } from "../../store/workspace";
import type { BranchGate } from "./useBranchGate";

/** Sits above the composer while sending is blocked by a branch problem. */
export function BranchBanner({ gate }: { gate: BranchGate }) {
  const thread = useActiveThread();
  const switchBranch = useGit((s) => s.switchBranch);
  const [busy, setBusy] = useState(false);

  if ((gate.state !== "mismatch" && gate.state !== "missing") || !thread) return null;
  const rootId = thread.worktreeId ?? thread.projectId;

  return (
    <div className="branch-banner" role="status">
      <GitBranch size={14} />
      {gate.state === "mismatch" ? (
        <>
          <span>
            Checkout is on <b>{gate.current ?? "a detached HEAD"}</b>
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await switchBranch(rootId, gate.branch);
              setBusy(false);
            }}
          >
            Switch to {gate.branch}
          </button>
        </>
      ) : (
        <span>
          <b>{gate.branch}</b> no longer exists
        </span>
      )}
    </div>
  );
}
