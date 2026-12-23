import { useState } from "react";
import { GitPullRequestClosed, GitPullRequestDraft, TriangleAlert, type LucideIcon } from "lucide-react";
import type { ForgeWords } from "../../lib/forge";
import type { ChecksState, MergeMethod, MessageCount, PullAction, PullRequestDetails, Reviewer } from "../../lib/types";
import type { PullTab } from "../../store/pullDialog";
import { plural } from "../git/GitActionDialog";
import { Button } from "../ui/Button";
import { Loading, Skeleton } from "../ui/Skeleton";
import { SplitButton } from "../ui/SplitButton";
import { StatusMark, type Status, type Tone } from "../ui/StatusMark";
import { mergeBlocker, type BusyAction } from "./usePullActions";

interface MergeStatus {
  tone: Tone;
  icon?: LucideIcon;
  running?: boolean;
  title: string;
  detail: string;
  /** The way forward, when there is one here. */
  action?: PullAction | "merge";
}

function statusOf(pull: PullRequestDetails, forge: ForgeWords): MergeStatus {
  const { state, merge, base, canEdit } = pull;
  if (state === "merged") return { tone: "merged", title: "Merged", detail: `Its changes are in ${base}` };
  if (state === "closed") {
    return { tone: "bad", icon: GitPullRequestClosed, title: "Closed", detail: "It was closed without merging", action: "reopen" };
  }
  if (state === "draft") {
    return { tone: "none", icon: GitPullRequestDraft, title: "Still a draft", detail: "Mark it ready for review to merge it", action: "ready" };
  }
  const blocked = { tone: "wait" as const, icon: TriangleAlert, action: "merge" as const };
  switch (merge?.state) {
    case "ready":
      return { tone: "good", title: "Ready to merge", detail: "All requirements are met", action: "merge" };
    case "unstable":
      return { ...blocked, title: "Can be merged", detail: "Some checks that aren't required failed or still run" };
    case "conflicts":
      return { ...blocked, tone: "bad", icon: undefined, title: `Conflicts with ${base}`, detail: "Resolve them to merge it" };
    case "behind":
      return { ...blocked, title: `Behind ${base}`, detail: `Update the branch with ${base} to merge it` };
    case "blocked":
      return { ...blocked, title: "Merging is blocked", detail: merge.reason ?? "Needs a review or a required check" };
    case "checking":
      return { ...blocked, tone: "none", running: true, title: "Checking for conflicts", detail: `${forge.name} is still working it out` };
    default:
      return {
        ...blocked,
        tone: "none",
        title: "Merge status unknown",
        detail: canEdit ? `${forge.name} didn't say. Refresh to ask again` : `Connect ${forge.name} in Settings to merge`,
      };
  }
}

export const CHECKS: Record<ChecksState, Status> = {
  passed: { tone: "good", label: "Checks passed" },
  failed: { tone: "bad", label: "Checks failed" },
  running: { tone: "wait", label: "Checks running", running: true },
};

function commentsOf({ total, unresolved }: MessageCount): Status {
  if (unresolved > 0) return { tone: "wait", label: `${unresolved} unresolved` };
  return { tone: "none", label: total > 0 ? plural(total, "comment") : "No comments" };
}

function reviewsOf(reviewers: Reviewer[]): Status {
  const having = (state: Reviewer["state"]) => reviewers.filter((r) => r.state === state).length;
  if (having("changesRequested") > 0) return { tone: "bad", label: "Changes requested" };
  if (having("approved") > 0) return { tone: "good", label: plural(having("approved"), "approval") };
  if (having("requested") > 0) return { tone: "wait", label: "Waiting for review" };
  return { tone: "none", label: "No reviews" };
}

interface MergeBoxProps {
  forge: ForgeWords;
  pull: PullRequestDetails;
  checks: ChecksState | null;
  messages: MessageCount | null;
  busy: BusyAction | null;
  act: (action: PullAction) => void;
  merge: (method: MergeMethod) => Promise<void>;
  /** Commits of its branch that are only on this Mac. */
  unpushed: number;
  onTab: (tab: PullTab) => void;
}

/** Whether it can be merged, the button to do it, and what that depends on. */
export function MergeBox({ forge, pull, checks, messages, busy, act, merge, unpushed, onTab }: MergeBoxProps) {
  const { tone, icon, running, title, detail, action } = statusOf(pull, forge);
  const isMerge = action === "merge";
  const isOff = busy !== null || !pull.canEdit || (isMerge && mergeBlocker(pull.merge, forge) !== undefined);
  // Filled only when it is what to do next.
  const isNext = action === "ready" || (isMerge && pull.merge?.state === "ready");
  const className = `btn${isNext ? " btn-primary" : ""}`;

  return (
    <section className="pull-card merge-box" aria-label="Merge">
      <StatusMark tone={tone} icon={icon} running={running} size={30} />
      <div className="merge-text">
        <b>{title}</b>
        <span className="text-2">{detail}</span>
      </div>
      {action === "merge" ? (
        <MergeButton forge={forge} methods={pull.merge?.methods ?? []} className={className} busy={busy === "merge"} disabled={isOff} merge={merge} />
      ) : (
        action && (
          <Button className={className} busy={busy === action} disabled={isOff} onClick={() => act(action)}>
            {forge.actions[action].label}
          </Button>
        )
      )}
      <div className="merge-chips">
        <Chip status={checks ? CHECKS[checks] : { tone: "none", label: "No checks" }} opens="Pipelines" onOpen={() => onTab("pipeline")} />
        <Chip status={reviewsOf(pull.reviewers)} />
        {/* Unknown until the forge is connected. */}
        {messages && <Chip status={commentsOf(messages)} opens="Messages" onOpen={() => onTab("messages")} />}
        {isMerge && unpushed > 0 && (
          <Chip status={{ tone: "wait", icon: TriangleAlert, label: `${plural(unpushed, "unpushed commit")} won't be included` }} />
        )}
      </div>
    </section>
  );
}

interface MergeButtonProps {
  forge: ForgeWords;
  /** The ones the repository allows. */
  methods: MergeMethod[];
  className: string;
  busy: boolean;
  disabled: boolean;
  merge: (method: MergeMethod) => Promise<void>;
}

/** Merges at once, the way its caret picked: the button itself says which. */
function MergeButton({ forge, methods, className, busy, disabled, merge }: MergeButtonProps) {
  const [picked, setPicked] = useState<MergeMethod | null>(null);
  const method = picked && methods.includes(picked) ? picked : (methods[0] ?? "merge");
  const onClick = () => void merge(method);
  return (
    <span className="merge-glow">
      {methods.length > 1 ? (
        <SplitButton
          options={methods.map((id) => ({ id, label: forge.methods[id].action, about: forge.methods[id].about }))}
          value={method}
          onPick={setPicked}
          menuLabel="Merge method"
          className={className}
          busy={busy}
          disabled={disabled}
          onClick={onClick}
        />
      ) : (
        <Button className={className} busy={busy} disabled={disabled} onClick={onClick}>
          {forge.methods[method].action}
        </Button>
      )}
    </span>
  );
}

interface ChipProps {
  status: Status;
  /** The tab that says more. */
  opens?: string;
  onOpen?: () => void;
}

/** One of the things that decide it. */
function Chip({ status: { label, ...mark }, opens, onOpen }: ChipProps) {
  const content = (
    <>
      <StatusMark {...mark} />
      {label}
    </>
  );
  const className = `status-chip is-${mark.tone}`;
  if (!onOpen) return <span className={className}>{content}</span>;
  return (
    <button type="button" className={className} title={`Open ${opens}`} onClick={onOpen}>
      {content}
    </button>
  );
}

export function MergeBoxSkeleton() {
  return (
    <Loading label="Loading merge status" className="pull-card merge-box">
      <Skeleton width={30} height={30} round />
      <div className="merge-text">
        <span className="skeleton-line">
          <Skeleton width={120} />
        </span>
        <span className="skeleton-line">
          <Skeleton width={190} />
        </span>
      </div>
      <Skeleton width={172} height={30} />
      <div className="merge-chips">
        <Skeleton width={124} height={26} round />
        <Skeleton width={102} height={26} round />
        <Skeleton width={112} height={26} round />
      </div>
    </Loading>
  );
}
