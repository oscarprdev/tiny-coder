import { useEffect, useState, type ReactNode } from "react";
import { gitMergePullRequest, gitPullRequestAction } from "../../lib/commands";
import type { ForgeWords } from "../../lib/forge";
import type { Mergeability, MergeMethod, PullAction, PullRequest } from "../../lib/types";
import { useForge } from "../../store/forge";
import { useGitProject } from "../../store/git";
import { reportError, useToasts } from "../../store/toasts";
import { placeLabel } from "../../store/workspace";
import { MergeDialog } from "../git/MergeDialog";
import { ConfirmDialog } from "../ui/ConfirmDialog";

/** Why an open pull request can't be merged now; undefined when it can. */
export function mergeBlocker(merge: Mergeability | null, forge: ForgeWords): string | undefined {
  switch (merge?.state) {
    case "ready":
    case "unstable":
      return undefined;
    case "blocked":
      return merge.reason ?? "Needs a review or a required check";
    case "behind":
      return `Behind ${merge.base}`;
    case "conflicts":
      return `Conflicts with ${merge.base}`;
    case "checking":
      return `${forge.name} is still checking`;
    default:
      return "Couldn't read its merge status";
  }
}

/** A change the forge can be making. */
export type BusyAction = PullAction | "merge";

interface PullActions {
  /** The change the forge is making now. It lasts until the new state is read. */
  busy: BusyAction | null;
  /** Merge and close ask first. */
  act: (action: BusyAction) => void;
  /** Merges at once. */
  merge: (method: MergeMethod) => Promise<void>;
  /** Commits of its branch that are only on this Mac, which a merge leaves out. */
  unpushed: number;
  /** What asks. Render it. */
  dialogs: ReactNode;
}

/** The state changes of a pull request, shared by its row in the overview and its dialog. */
export function usePullActions(
  rootId: string,
  /** `head`, when known, tells whether the folder's unpushed commits are its own. */
  pr: (PullRequest & { head?: string }) | undefined,
  reload: () => Promise<void>,
  /** Sees each change the forge is asked for, from start to end. */
  track: (action: BusyAction, work: () => Promise<void>) => Promise<void> = (_, work) => work(),
): PullActions {
  const overview = useGitProject(rootId).overview;
  const forge = useForge(rootId);
  const [busy, setBusy] = useState<BusyAction | null>(null);
  const [asked, setAsked] = useState<{ action: "close" | "merge"; number: number } | null>(null);
  // A question is about one pull request: it goes with it and never comes back for another.
  const stale = asked !== null && asked.number !== pr?.number;
  useEffect(() => {
    if (stale) setAsked(null);
  }, [stale]);
  const asking = stale ? null : (asked?.action ?? null);

  const run = async (action: PullAction) => {
    if (!pr || busy) return;
    setBusy(action);
    const where = placeLabel(rootId, forge.ref(pr.number));
    await track(action, async () => {
      try {
        await gitPullRequestAction(rootId, pr.number, action);
        useToasts.getState().show(forge.actions[action].done, where);
      } catch (e) {
        reportError(e, `${forge.actions[action].failed} · ${where}`);
      }
      await reload();
    });
    setBusy(null);
  };

  const merge = async (method: MergeMethod) => {
    if (!pr?.merge || busy) return;
    setBusy("merge");
    const where = placeLabel(rootId, forge.ref(pr.number));
    const { headSha } = pr.merge;
    await track("merge", async () => {
      try {
        await gitMergePullRequest(rootId, pr.number, method, headSha);
        useToasts.getState().show(forge.merged, where);
      } catch (e) {
        reportError(e, `Merge failed · ${where}`);
      }
      // Also after a refusal: what the app shows is old by then.
      await reload();
    });
    setBusy(null);
  };

  const act = (action: BusyAction) => {
    if (action === "merge" || action === "close") {
      if (pr) setAsked({ action, number: pr.number });
    }
    else void run(action);
  };

  const isOwnBranch = !pr?.head || overview?.branch === pr.head;
  const unpushed = isOwnBranch ? (overview?.ahead ?? 0) : 0;
  const dialogs = pr && (
    <>
      {asking === "close" && (
        <ConfirmDialog
          title={`Close ${forge.noun}?`}
          body={`${forge.ref(pr.number)} ${pr.title}`}
          confirmLabel={forge.actions.close.label}
          danger
          onConfirm={() => {
            setAsked(null);
            void run("close");
          }}
          onClose={() => setAsked(null)}
        />
      )}
      {asking === "merge" && pr.merge && (
        <MergeDialog
          forge={forge}
          pr={pr}
          merge={pr.merge}
          unpushed={unpushed}
          busy={busy === "merge"}
          onMerge={(method) => void merge(method).then(() => setAsked(null))}
          onClose={() => setAsked(null)}
        />
      )}
    </>
  );

  return { busy, act, merge, unpushed, dialogs };
}
