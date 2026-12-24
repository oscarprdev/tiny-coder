import { useEffect, useState } from "react";
import { gitPullRequestPlan } from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import type { PullRequestPlan } from "../../lib/types";
import { useForge } from "../../store/forge";
import { usePulls } from "../../store/pulls";

/** What a folder's branch said about opening a pull request. */
interface Checked {
  rootId: string;
  branch: string;
  plan: PullRequestPlan | null;
  /** Why it can't be opened. */
  reason: string | null;
}

/**
 * Whether a pull request can be opened from `branch`. Nothing is asked while `asked` is falsy, and
 * a new value of it asks again, so the answer is never old.
 */
export function usePullRequestCheck(rootId: string, branch: string | null, asked: unknown) {
  const [checked, setChecked] = useState<Checked | null>(null);
  const pulls = usePulls((s) => s.byRoot[rootId]);
  const { noun } = useForge(rootId);

  useEffect(() => {
    if (!asked || !branch) return;
    let current = true;
    setChecked(null);
    gitPullRequestPlan(rootId, branch).then(
      (plan) => current && setChecked({ rootId, branch, plan, reason: plan.blocker }),
      (e) => current && setChecked({ rootId, branch, plan: null, reason: toAppError(e).message }),
    );
    return () => {
      current = false;
    };
  }, [rootId, branch, asked]);

  const known = checked?.rootId === rootId && checked.branch === branch ? checked : null;
  const hasOpen = pulls?.branch === branch && pulls.items.some((pr) => pr.state === "open" || pr.state === "draft");
  const reason = hasOpen ? `A ${noun} is already open` : (known?.reason ?? undefined);
  return { plan: reason ? null : (known?.plan ?? null), reason };
}
