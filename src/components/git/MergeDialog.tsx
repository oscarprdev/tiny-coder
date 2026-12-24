import { useRef, useState, type FormEvent } from "react";
import type { ForgeWords } from "../../lib/forge";
import type { Mergeability, MergeMethod, PullRequest } from "../../lib/types";
import { useDialogFocus } from "../../lib/useDialogFocus";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { plural } from "./GitActionDialog";

interface MergeProps {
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
export function MergeDialog(props: MergeProps) {
  const { forge, pr, merge, busy, onMerge, onClose } = props;
  const [picked, setPicked] = useState<MergeMethod>(merge.methods[0] ?? "merge");
  return (
    <ConfirmDialog
      busy={busy}
      title={`Merge into ${merge.base}?`}
      body={`${forge.ref(pr.number)} ${pr.title}`}
      confirmLabel="Merge"
      onConfirm={() => onMerge(picked)}
      onClose={onClose}
    >
      <MergeChoice {...props} picked={picked} onPick={setPicked} />
    </ConfirmDialog>
  );
}

/** The same question as a form, for the island over the composer. */
export function MergeForm(props: MergeProps) {
  const { forge, pr, merge, busy, onMerge, onClose } = props;
  const [picked, setPicked] = useState<MergeMethod>(merge.methods[0] ?? "merge");
  const box = useRef<HTMLFormElement>(null);
  useDialogFocus(box, '[aria-checked="true"], [type="submit"]');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onMerge(picked);
  };

  return (
    <form ref={box} className="conflicts-form is-ask" tabIndex={-1} onSubmit={submit}>
      <p className="conflicts-line">
        {forge.ref(pr.number)} {pr.title} into {merge.base}
      </p>
      <MergeChoice {...props} picked={picked} onPick={setPicked} />
      <div className="island-form-actions" onMouseDown={(e) => e.preventDefault()}>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Cancel
        </button>
        <Button type="submit" className="btn btn-sm btn-primary" busy={busy}>
          Merge
        </Button>
      </div>
    </form>
  );
}

/** How to merge, and what to know before. */
function MergeChoice({
  forge,
  pr,
  merge,
  unpushed,
  busy,
  picked,
  onPick,
}: MergeProps & { picked: MergeMethod; onPick: (method: MergeMethod) => void }) {
  const unresolved = pr.messages?.unresolved ?? 0;
  const warnings = [
    merge.state === "unstable" && (pr.checks === "running" ? "Some checks are still running" : "Some checks didn't pass"),
    unresolved > 0 && plural(unresolved, "unresolved conversation"),
    unpushed > 0 && `${plural(unpushed, "unpushed commit")} won't be included`,
  ].filter((w) => w !== false);

  return (
    <>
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
              onClick={() => onPick(method)}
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
    </>
  );
}
