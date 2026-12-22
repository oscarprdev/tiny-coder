import { useState, type ReactNode } from "react";
import { gitPullRequestAction } from "../../lib/commands";
import type { Mergeability, PullAction, PullRequest } from "../../lib/types";
import { useGitProject } from "../../store/git";
import { reportError, useToasts } from "../../store/toasts";
import { placeLabel } from "../../store/workspace";
import { MergeDialog } from "../git/MergeDialog";
import { ConfirmDialog } from "../ui/ConfirmDialog";

export const PULL_ACTIONS: Record<PullAction, { label: string; done: string; failed: string }> = {
  ready: { label: "Ready for review", done: "Marked ready for review", failed: "Ready for review failed" },
  draft: { label: "Convert to draft", done: "Converted to draft", failed: "Convert to draft failed" },
  close: { label: "Close pull request", done: "Closed pull request", failed: "Close failed" },
  reopen: { label: "Reopen pull request", done: "Reopened pull request", failed: "Reopen failed" },
};

/** Why an open pull request can't be merged now; undefined when it can. */
export function mergeBlocker(merge: Mergeability | null): string | undefined {
  switch (merge?.state) {
    case "ready":
    case "unstable":
      return undefined;
    case "blocked":
      return "Needs a review or a required check";
    case "behind":
      return `Behind ${merge.base}`;
    case "conflicts":
      return `Conflicts with ${merge.base}`;
    case "checking":
      return "GitHub is still checking";
    default:
      return "Couldn't read its merge status";
  }
}

interface PullActions {
  /** The change GitHub is making now. It lasts until the new state is read. */
  busy: PullAction | null;
  /** Merge and close ask first. */
  act: (action: PullAction | "merge") => void;
  /** What asks. Render it. */
  dialogs: ReactNode;
}

/** The state changes of a pull request, shared by its row in the overview and its dialog. */
export function usePullActions(
  rootId: string,
  /** `head`, when known, tells whether the folder's unpushed commits are its own. */
  pr: (PullRequest & { head?: string }) | undefined,
  reload: () => Promise<void>,
): PullActions {
  const overview = useGitProject(rootId).overview;
  const [busy, setBusy] = useState<PullAction | null>(null);
  const [asking, setAsking] = useState<"close" | "merge" | null>(null);

  const run = async (action: PullAction) => {
    if (!pr || busy) return;
    setBusy(action);
    const where = placeLabel(rootId, `#${pr.number}`);
    try {
      await gitPullRequestAction(rootId, pr.number, action);
      useToasts.getState().show(PULL_ACTIONS[action].done, where);
    } catch (e) {
      reportError(e, `${PULL_ACTIONS[action].failed} · ${where}`);
    }
    await reload();
    setBusy(null);
  };

  const act = (action: PullAction | "merge") => {
    if (action === "merge" || action === "close") setAsking(action);
    else void run(action);
  };

  const isOwnBranch = !pr?.head || overview?.branch === pr.head;
  const dialogs = pr && (
    <>
      {asking === "close" && (
        <ConfirmDialog
          title="Close pull request?"
          body={`#${pr.number} ${pr.title}`}
          confirmLabel="Close pull request"
          danger
          onConfirm={() => {
            setAsking(null);
            void run("close");
          }}
          onClose={() => setAsking(null)}
        />
      )}
      {asking === "merge" && pr.merge && (
        <MergeDialog
          rootId={rootId}
          pr={pr}
          merge={pr.merge}
          unpushed={isOwnBranch ? (overview?.ahead ?? 0) : 0}
          onDone={reload}
          onClose={() => setAsking(null)}
        />
      )}
    </>
  );

  return { busy, act, dialogs };
}
