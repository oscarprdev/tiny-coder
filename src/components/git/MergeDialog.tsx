import { useState } from "react";
import type { ForgeWords } from "../../lib/forge";
import type { Mergeability, MergeMethod, PullRequest } from "../../lib/types";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { plural } from "./GitActionDialog";

interface MergeDialogProps {
  forge: ForgeWords;
  pr: PullRequest;
  merge: Mergeability;
  /** Commits of its branch that are only on this Mac. */
  unpushed: number;
  busy: boolean;
  onMerge: (method: MergeMethod) => void;
  onClose: () => void;
}

/** Asks how to merge a pull request from its row in the overview. In its own dialog the button has the choice (`MergeBox`). */
export function MergeDialog({ forge, pr, merge, unpushed, busy, onMerge, onClose }: MergeDialogProps) {
  const [picked, setPicked] = useState<MergeMethod>(merge.methods[0] ?? "merge");

  const unresolved = pr.messages?.unresolved ?? 0;
  const warnings = [
    merge.state === "unstable" && (pr.checks === "running" ? "Some checks are still running" : "Some checks didn't pass"),
    unresolved > 0 && plural(unresolved, "unresolved conversation"),
    unpushed > 0 && `${plural(unpushed, "unpushed commit")} won't be included`,
  ].filter((w) => w !== false);

  return (
    <ConfirmDialog
      busy={busy}
      title={`Merge into ${merge.base}?`}
      body={`${forge.ref(pr.number)} ${pr.title}`}
      confirmLabel="Merge"
      onConfirm={() => onMerge(picked)}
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
              {forge.methods[method].label}
            </button>
          ))}
        </div>
      )}
      <p className="merge-note text-3">{forge.methods[picked].about}</p>
      {warnings.map((warning) => (
        <p key={warning} className="merge-note is-warning">
          {warning}
        </p>
      ))}
    </ConfirmDialog>
  );
}
