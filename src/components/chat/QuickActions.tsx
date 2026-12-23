import { Suspense, useEffect, useState } from "react";
import { ChevronDown, GitPullRequest, Plus, SquareTerminal, Zap } from "lucide-react";
import { gitPullRequestPlan } from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import type { PullRequestPlan } from "../../lib/types";
import { useCustomActions } from "../../store/customActions";
import { useForge } from "../../store/forge";
import { isNotRepo, useGitProject } from "../../store/git";
import { usePulls } from "../../store/pulls";
import { useUi } from "../../store/ui";
import { CreatePullRequestDialog } from "../Dialogs";
import { GitActionDialog, GitActionMenuItems, type GitActionKind } from "../git/GitActionDialog";
import { HoverList } from "../ui/HoverList";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor, type MenuAnchor } from "../ui/Menu";
import { Spinner } from "../ui/Spinner";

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

/**
 * The user's own actions, each run at once: they wrote it. One running in the folder offers to stop it.
 * A long list scrolls.
 */
function CustomActionItems({ rootId, onPick }: { rootId: string; onPick: () => void }) {
  const items = useCustomActions((s) => s.items);
  const running = useCustomActions((s) => s.running[rootId]);
  const run = useCustomActions((s) => s.run);
  const stop = useCustomActions((s) => s.stop);

  return (
    <HoverList className="menu-scroll">
      {items?.map((action) => {
        const busy = running?.includes(action.id) ?? false;
        return (
          <MenuItem
            key={action.id}
            icon={busy ? <Spinner size={14} /> : <SquareTerminal size={14} />}
            label={busy ? `Stop ${action.title}` : action.title}
            onSelect={() => {
              onPick();
              if (busy) stop(rootId, action.id);
              else void run(rootId, action);
            }}
          />
        );
      })}
    </HoverList>
  );
}

/**
 * The overview's "Quick actions": the common git actions on the checked-out branch, each behind a
 * dialog, then the user's custom actions and adding one, which need no repository.
 */
export function QuickActions({ projectId, worktreeId }: { projectId: string; worktreeId: string | null }) {
  const rootId = worktreeId ?? projectId;
  const git = useGitProject(rootId);
  const menu = useMenuAnchor();
  const [action, setAction] = useState<GitActionKind | null>(null);
  const [creating, setCreating] = useState<{ rootId: string; branch: string; plan: PullRequestPlan } | null>(null);
  const branch = git.overview?.branch ?? null;
  const gitBranch = isNotRepo(git) ? null : branch;
  const pullRequest = usePullRequestCheck(rootId, gitBranch, menu.anchor);
  const forge = useForge(rootId);
  const hasCustom = useCustomActions((s) => Boolean(s.items?.length));
  const busy = useCustomActions((s) => Boolean(s.running[rootId]));
  const load = useCustomActions((s) => s.load);
  const openQuickSheet = useUi((s) => s.openQuickSheet);

  // Also on each opening, which tries again after a failed read.
  useEffect(() => {
    void load();
  }, [load, menu.anchor]);

  return (
    <>
      <button
        type="button"
        className="overview-row hover-item"
        title="Quick actions"
        onClick={(e) => menu.openAt(e)}
      >
        {busy ? <Spinner size={15} /> : <Zap size={15} />}
        <span>Quick actions</span>
        <ChevronDown size={13} className="overview-caret" />
      </button>

      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={menu.close} align="end" width={250}>
          {gitBranch && (
            <>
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
                  if (pullRequest.plan) setCreating({ rootId, branch: gitBranch, plan: pullRequest.plan });
                }}
              />
            </>
          )}
          {gitBranch && <MenuSeparator />}
          {hasCustom && <CustomActionItems rootId={rootId} onPick={menu.close} />}
          <MenuItem
            icon={<Plus size={14} />}
            label="Add custom"
            onSelect={() => {
              menu.close();
              openQuickSheet({ kind: "newAction" });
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
