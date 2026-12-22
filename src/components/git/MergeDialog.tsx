import { useState } from "react";
import { gitMergePullRequest } from "../../lib/commands";
import type { Mergeability, MergeMethod, PullRequest } from "../../lib/types";
import { useGitProject } from "../../store/git";
import { reportError, useToasts } from "../../store/toasts";
import { placeLabel } from "../../store/workspace";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { plural } from "./GitActionDialog";

const METHODS: Record<MergeMethod, { label: string; about: string }> = {
  merge: { label: "Merge commit", about: "Keeps every commit and adds a merge commit." },
  squash: { label: "Squash", about: "Combines every commit into one." },
  rebase: { label: "Rebase", about: "Adds every commit to the base, without a merge commit." },
};

interface MergeDialogProps {
  /** The project or worktree folder the pull request's branch is checked out in. */
  rootId: string;
  pr: PullRequest;
  merge: Mergeability;
  /** Runs once GitHub answered, also with a refusal: what the list says is old by then. */
  onDone: () => void;
  onClose: () => void;
}

/** Asks how to merge a pull request, then merges it on GitHub. */
export function MergeDialog({ rootId, pr, merge, onDone, onClose }: MergeDialogProps) {
  const unpushed = useGitProject(rootId).overview?.ahead ?? 0;
  const [picked, setPicked] = useState<MergeMethod>(merge.methods[0] ?? "merge");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    const where = placeLabel(rootId, `#${pr.number}`);
    try {
      await gitMergePullRequest(rootId, pr.number, picked, merge.headSha);
      useToasts.getState().show("Merged pull request", where);
    } catch (e) {
      reportError(e, `Merge failed · ${where}`);
    }
    onDone();
    onClose();
  };

  const warnings = [
    merge.state === "unstable" && (pr.checks === "running" ? "Some checks are still running" : "Some checks didn't pass"),
    unpushed > 0 && `${plural(unpushed, "unpushed commit")} won't be included`,
  ].filter((w) => w !== false);

  return (
    <ConfirmDialog
      busy={busy}
      title={`Merge into ${merge.base}?`}
      body={`#${pr.number} ${pr.title}`}
      confirmLabel={busy ? "Merging…" : "Merge"}
      onConfirm={() => void submit()}
      onClose={onClose}
    >
      {merge.methods.length > 1 && (
        <div className="scope-toggle merge-methods" role="radiogroup" aria-label="Merge method">
          <span className="scope-indicator" aria-hidden />
          {merge.methods.map((method) => (
            <button
              key={method}
              type="button"
              autoFocus={picked === method}
              role="radio"
              aria-checked={picked === method}
              className={`scope-btn${picked === method ? " is-on" : ""}`}
              disabled={busy}
              onClick={() => setPicked(method)}
            >
              {METHODS[method].label}
            </button>
          ))}
        </div>
      )}
      <p className="merge-note text-3">{METHODS[picked].about}</p>
      {warnings.map((warning) => (
        <p key={warning} className="merge-note is-warning">
          {warning}
        </p>
      ))}
    </ConfirmDialog>
  );
}
