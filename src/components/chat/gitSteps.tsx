import type { ReactNode } from "react";
import {
  ArrowDownToLine,
  ArrowUpDown,
  ArrowUpFromLine,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  MessageSquare,
  Plug,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import type { ForgeWords } from "../../lib/forge";
import type { GitAction } from "../../lib/gitActions";
import type { GitOperation, PullRequest } from "../../lib/types";
import { mergeBlocker } from "../pulls/usePullActions";
import { PullRequestIcon } from "../ui/PullRequestIcon";
import { RollingNumber } from "../ui/RollingNumber";
import { Spinner } from "../ui/Spinner";

/** How the git island words one action. */
export interface GitStep {
  icon: ReactNode;
  title: string;
  /** Short, beside the title on the chip or its segment. */
  detail: ReactNode;
  /** Its tooltip in a row, when it has no `hint`. */
  status: string;
  /** It can't be taken now. */
  off?: boolean;
  /** The chip's native tooltip. */
  hint?: string;
}

export interface GitFacts {
  forge: ForgeWords;
  rootId: string;
  branch: string | null;
  operation: GitOperation | null;
  conflictsWith: string | null;
  /** Uncommitted files. */
  changed: number;
  /** Tracked files among them: git starts no rebase nor merge over those. */
  dirty: boolean;
  ahead: number;
  behind: number;
  rewritten: boolean;
  /** The branch's open or draft pull request. */
  pull: PullRequest | undefined;
  /** What was read of it is about the commit checked out. */
  current: boolean;
}

const failedIcon = (
  <span className="agent-icon is-failed">
    <TriangleAlert size={12} />
  </span>
);

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

export function gitStep(action: GitAction, facts: GitFacts): GitStep {
  const { forge, rootId, branch, operation, conflictsWith, changed, dirty, ahead, behind, rewritten, pull } = facts;
  const ref = pull ? forge.ref(pull.number) : "";
  const base = pull?.merge?.base;
  const rolling = (value: number, one: string) => (
    <>
      <RollingNumber key={rootId} value={value} /> {value === 1 ? one : `${one}s`}
    </>
  );
  // Git starts neither a rebase nor a merge over uncommitted changes.
  const needsCommit = (status: string) => ({ status: dirty ? "Commit your changes first" : status, off: dirty });

  switch (action) {
    case "conflicts":
      return {
        icon: failedIcon,
        title: "Fix conflicts",
        detail: operation ? `${operation} in progress` : `with ${conflictsWith?.replace(/^origin\//, "")}`,
        ...(operation ? { status: `${operation} in progress` } : needsCommit(`with ${conflictsWith}`)),
      };
    case "commit":
      return {
        icon: <GitCommitHorizontal size={12} />,
        title: "Commit",
        detail: rolling(changed, "file"),
        status: count(changed, "file"),
      };
    case "push":
      return {
        icon: <ArrowUpFromLine size={12} />,
        title: rewritten ? "Force push" : "Push",
        detail: rewritten ? "Rewritten" : rolling(ahead, "commit"),
        status: rewritten ? "Rewritten since the last push" : count(ahead, "commit"),
      };
    case "pull": {
      // Without a fetch only the forge knows there is something new, not how much.
      const status = behind > 0 ? count(behind, "commit") : "New commits";
      return { icon: <ArrowDownToLine size={12} />, title: "Pull", detail: status, status };
    }
    case "sync":
      return {
        icon: <ArrowUpDown size={12} />,
        title: "Sync",
        detail: "Both sides changed",
        ...needsCommit("Both sides changed"),
      };
    case "connect": {
      const status = pull ? `To change ${ref}` : `To open a ${forge.noun}`;
      return { icon: <Plug size={12} />, title: `Connect ${forge.name}`, detail: null, status };
    }
    case "create":
      return { icon: <GitPullRequest size={12} />, title: `Create ${forge.noun}`, detail: null, status: `from ${branch}` };
    case "checks":
      return { icon: failedIcon, title: "Fix checks", detail: `${ref} · Failed`, status: `${ref} · Failed` };
    case "comments": {
      const status = `${pull?.messages?.unresolved ?? 0} unresolved`;
      return { icon: <MessageSquare size={12} />, title: "Address comments", detail: status, status };
    }
    case "update":
      return {
        icon: <RefreshCw size={12} />,
        title: "Update branch",
        detail: `Behind ${base}`,
        ...needsCommit(`Behind ${base}`),
      };
    case "ready":
      return {
        icon: <PullRequestIcon state="open" size={12} />,
        title: forge.actions.ready.label,
        detail: `${ref} · Draft`,
        status: `${ref} · Draft`,
      };
    case "merge": {
      const status =
        pull?.checks === "failed" ? "Some checks failed" : pull?.checks === "running" ? "Checks are running" : `Into ${base}`;
      return { icon: <GitMerge size={12} />, title: "Merge", detail: ref, status };
    }
    case "resolve": {
      const status = `${pull?.messages?.unresolved ?? 0} addressed`;
      return { icon: <MessageSquare size={12} />, title: "Review comments", detail: status, status };
    }
    case "view":
      return viewStep(facts, ref);
  }
}

/** Opening the pull request, named after what is being waited for or what stops it. */
function viewStep({ forge, pull, current }: GitFacts, ref: string): GitStep {
  const open = { icon: <PullRequestIcon state={pull?.state ?? "open"} size={12} />, detail: ref, status: ref };
  // Only signed in is it read again by itself (`usePullsSync`): else nothing is being waited for.
  const signedIn = pull !== undefined && pull.messages !== null;
  const waiting = signedIn ? { ...open, icon: <Spinner size={12} /> } : open;
  const merge = pull?.merge?.state;
  if (!current || merge === "checking") return { ...waiting, title: signedIn ? "Checking" : `Open ${forge.noun}` };
  if (pull?.checks === "running") return { ...waiting, title: "Checks running" };
  if (pull?.checks === "failed") return { ...open, title: "See checks" };
  if (pull?.state === "open" && (merge === "blocked" || merge === "behind" || merge === "conflicts")) {
    const reason = mergeBlocker(pull.merge, forge);
    return { ...open, title: "Blocked", status: reason ?? ref, hint: reason };
  }
  return { ...open, title: `Open ${forge.noun}` };
}
