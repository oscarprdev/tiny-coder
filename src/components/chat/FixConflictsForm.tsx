import { useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ChevronRight } from "lucide-react";
import type { ConflictFix } from "../../lib/gitActions";
import type { GitOperation } from "../../lib/types";
import { useDialogFocus } from "../../lib/useDialogFocus";
import { useEscape } from "../../lib/useEscape";
import { PickerRows } from "../automations/Picker";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { MenuItem, MenuLabel } from "../ui/Menu";
import { Segmented } from "../ui/Segmented";

type How = "rebase" | "merge";

const HOW: { id: How; label: string }[] = [
  { id: "rebase", label: "Rebase" },
  { id: "merge", label: "Merge" },
];

export interface ConflictsTarget {
  /** A merge or rebase left halfway through: then there is nothing to choose. */
  operation: GitOperation | null;
  branch: string | null;
  /** The branch it conflicts with, chosen at first. */
  base: string | null;
  defaultBranch: string | null;
  /** The local ones. */
  branches: string[];
}

interface FixConflictsFormProps extends ConflictsTarget {
  /** What it is for, on the button and over the branches' form. */
  title: string;
  /** Submitting takes the thread to Full access. */
  raisesAccess: boolean;
  onSubmit: (fix: ConflictFix) => void;
}

/**
 * How the agent is to solve the conflicts: against which branch, by rebase or by merge. The
 * branches take the form's place rather than open over it.
 */
export function FixConflictsForm({ title, operation, branch, base, defaultBranch, branches, raisesAccess, onSubmit }: FixConflictsFormProps) {
  const box = useRef<HTMLDivElement>(null);
  const [origin, setOrigin] = useState(base ?? "");
  const [how, setHow] = useState<How>("rebase");
  /** Null until the branches have been open, then whether they are. */
  const [picking, setPicking] = useState<boolean | null>(null);
  useDialogFocus(box, '[type="submit"]');

  // Origin's copy is preferred: the local default as the base says there is none.
  const remote = defaultBranch && base !== defaultBranch ? `origin/${defaultBranch}` : null;
  const choices = [...new Set([base, remote, ...branches.filter((b) => b !== branch)])].filter((b) => b !== null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (operation) onSubmit({ operation });
    else if (branch && origin) onSubmit({ branch, origin, how });
  };

  return (
    <div ref={box} className="conflicts-form" tabIndex={-1}>
      {picking ? (
        <Branches
          choices={choices}
          current={origin}
          onBack={() => setPicking(false)}
          onPick={(next) => {
            setOrigin(next);
            setPicking(false);
          }}
        />
      ) : (
        <form onSubmit={submit}>
          {operation ? (
            <p className="conflicts-line">A {operation} is in progress.</p>
          ) : (
            <>
              <div className="field">
                <span>Origin branch</span>
                {/* Coming back from the branches, the focus is on it again. */}
                <button type="button" className="conflicts-base" autoFocus={picking === false} onClick={() => setPicking(true)}>
                  <span className="truncate">{origin}</span>
                  <ChevronRight size={13} />
                </button>
              </div>
              <Segmented label="How" options={HOW} value={how} onChange={setHow} />
            </>
          )}
          {raisesAccess && <p className="conflicts-note">Switches this thread to Full access, to run git.</p>}
          <button type="submit" className="btn btn-sm btn-primary">
            {title}
          </button>
        </form>
      )}
    </div>
  );
}

interface RaiseAccessFormProps {
  title: string;
  /** The level the thread is switched to, and what for. */
  note: string;
  onSubmit: () => void;
}

/** Asks before a one-click request raises the thread's permission. */
export function RaiseAccessForm({ title, note, onSubmit }: RaiseAccessFormProps) {
  const box = useRef<HTMLFormElement>(null);
  useDialogFocus(box, '[type="submit"]');

  return (
    <form
      ref={box}
      className="conflicts-form is-ask"
      tabIndex={-1}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <p className="conflicts-note">{note}</p>
      <button type="submit" className="btn btn-sm btn-primary">
        {title}
      </button>
    </form>
  );
}

interface AllowAccessFormProps {
  body: string;
  confirm: string;
  onAllow: () => void;
  onCancel: () => void;
}

/** The island's step for the question before Full access runs for the first time. */
export function AllowAccessForm({ body, confirm, onAllow, onCancel }: AllowAccessFormProps) {
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box, "[data-cancel]");

  return (
    <div ref={box} className="conflicts-form is-ask" tabIndex={-1}>
      <p className="conflicts-line">{body}</p>
      <div className="island-form-actions">
        <button type="button" className="btn btn-sm" data-cancel onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn-sm btn-primary btn-danger" onClick={onAllow}>
          {confirm}
        </button>
      </div>
    </div>
  );
}

interface BranchesProps {
  choices: string[];
  current: string;
  onPick: (branch: string) => void;
  onBack: () => void;
}

function Branches({ choices, current, onPick, onBack }: BranchesProps) {
  // Back to the form first, then the panel closes.
  useEscape(onBack);

  return (
    <>
      <div className="conflicts-head">
        <IconButton label="Back" size="sm" onClick={onBack}>
          <ArrowLeft size={14} />
        </IconButton>
        <MenuLabel>Origin branch</MenuLabel>
      </div>
      <PickerRows onClose={onBack}>
        <HoverList className="menu-scroll">
          {choices.map((choice) => (
            <MenuItem key={choice} label={choice} checked={choice === current} onSelect={() => onPick(choice)} />
          ))}
        </HoverList>
      </PickerRows>
    </>
  );
}
