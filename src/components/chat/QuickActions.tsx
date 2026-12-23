import { Suspense, useEffect, useState } from "react";
import { ChevronDown, GitPullRequest, Zap } from "lucide-react";
import { gitPullRequestPlan } from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import type { PullRequestPlan } from "../../lib/types";
import { useForge } from "../../store/forge";
import { isNotRepo, useGitProject } from "../../store/git";
import { usePulls } from "../../store/pulls";
import { CreatePullRequestDialog } from "../Dialogs";
import { GitActionDialog, GitActionMenuItems, type GitActionKind } from "../git/GitActionDialog";
import { Menu, MenuItem, useMenuAnchor, type MenuAnchor } from "../ui/Menu";

/** What a folder's branch said about opening a pull request. */
interface Checked {
  rootId: string;
  branch: string;
  plan: PullRequestPlan | null;
  /** Why it can't be opened. */
  reason: string | null;
}

/** Asks each time the menu opens, so the answer is never old. */
function usePullRequestCheck(rootId: string, branch: string | null, anchor: MenuAnchor | null) {
  const [checked, setChecked] = useState<Checked | null>(null);
  const pulls = usePulls((s) => s.byRoot[rootId]);
  const { noun } = useForge(rootId);

  useEffect(() => {
    if (!anchor || !branch) return;
    let current = true;
    setChecked(null);
    gitPullRequestPlan(rootId, branch).then(
      (plan) => current && setChecked({ rootId, branch, plan, reason: plan.blocker }),
      (e) => current && setChecked({ rootId, branch, plan: null, reason: toAppError(e).message }),
    );
    return () => {
      current = false;
    };
  }, [rootId, branch, anchor]);

  const known = checked?.rootId === rootId && checked.branch === branch ? checked : null;
  const hasOpen = pulls?.branch === branch && pulls.items.some((pr) => pr.state === "open" || pr.state === "draft");
  const reason = hasOpen ? `A ${noun} is already open` : (known?.reason ?? undefined);
  return { plan: reason ? null : (known?.plan ?? null), reason };
}

/** The overview's "Quick actions": the common git actions on the checked-out branch, each behind a dialog. */
export function QuickActions({ projectId, worktreeId }: { projectId: string; worktreeId: string | null }) {
  const rootId = worktreeId ?? projectId;
  const git = useGitProject(rootId);
  const menu = useMenuAnchor();
  const [action, setAction] = useState<GitActionKind | null>(null);
  const [creating, setCreating] = useState<{ rootId: string; branch: string; plan: PullRequestPlan } | null>(null);
  const branch = git.overview?.branch ?? null;
  const reason = isNotRepo(git) ? "Requires a git repository" : !branch ? "Needs a checked-out branch" : undefined;
  const pullRequest = usePullRequestCheck(rootId, branch, menu.anchor);
  const forge = useForge(rootId);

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
            rebaseTarget={`origin/${git.overview?.defaultBranch ?? "main"}`}
            onPick={(kind) => {
              menu.close();
              setAction(kind);
            }}
          />
          <MenuItem
            icon={<GitPullRequest size={14} />}
            label={`Create ${forge.noun}`}
            disabled={!pullRequest.plan}
            disabledReason={pullRequest.reason}
            onSelect={() => {
              menu.close();
              if (pullRequest.plan) setCreating({ rootId, branch, plan: pullRequest.plan });
            }}
          />
        </Menu>
      )}
      {action && branch && (
        <GitActionDialog kind={action} target={{ projectId, worktreeId, branch }} onClose={() => setAction(null)} />
      )}
      {creating && (
        <Suspense fallback={null}>
          <CreatePullRequestDialog {...creating} onClose={() => setCreating(null)} />
        </Suspense>
      )}
    </>
  );
}
