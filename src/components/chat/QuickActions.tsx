import { useState } from "react";
import { ChevronDown, Zap } from "lucide-react";
import { isNotRepo, useGitProject } from "../../store/git";
import { GitActionDialog, GitActionMenuItems, type GitActionKind } from "../git/GitActionDialog";
import { Menu, useMenuAnchor } from "../ui/Menu";

/** The overview's "Quick actions": the common git actions on the checked-out branch, each behind a dialog. */
export function QuickActions({ projectId, worktreeId }: { projectId: string; worktreeId: string | null }) {
  const git = useGitProject(worktreeId ?? projectId);
  const menu = useMenuAnchor();
  const [action, setAction] = useState<GitActionKind | null>(null);
  const branch = git.overview?.branch ?? null;
  const reason = isNotRepo(git) ? "Requires a git repository" : !branch ? "Needs a checked-out branch" : undefined;

  return (
    <>
      <button
        type="button"
        className="overview-row hover-item"
        disabled={reason !== undefined}
        title={reason ?? "Quick actions"}
        onClick={(e) => menu.openAt(e)}
      >
        <Zap size={15} />
        <span>Quick actions</span>
        <ChevronDown size={13} className="overview-caret" />
      </button>

      {menu.anchor && branch && (
        <Menu anchor={menu.anchor} onClose={menu.close} align="end" width={250}>
          <GitActionMenuItems
            checkedOut
            rebaseTarget={`origin/${git.overview?.defaultBranch ?? "main"}`}
            onPick={(kind) => {
              menu.close();
              setAction(kind);
            }}
          />
        </Menu>
      )}
      {action && branch && (
        <GitActionDialog kind={action} target={{ projectId, worktreeId, branch }} onClose={() => setAction(null)} />
      )}
    </>
  );
}
