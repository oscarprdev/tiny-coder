import { useEffect, useState, type KeyboardEvent } from "react";
import { ArrowRight, GitBranch } from "lucide-react";
import { gitBranchChanges } from "../../lib/commands";
import type { BranchChanges, PullRequestPlan } from "../../lib/types";
import { useGit, useGitProject } from "../../store/git";
import { useForge, useMe } from "../../store/forge";
import { useDraft } from "../../store/pullDrafts";
import { usePulls } from "../../store/pulls";
import { BasePicker, LabelChip, peopleOptions, Person, PullField, usePullOptions } from "../pulls/PullFields";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Switch } from "../ui/Switch";
import { plural } from "./GitActionDialog";
import { MarkdownEditor } from "./MarkdownEditor";

interface CreatePullRequestDialogProps {
  /** The project or worktree folder, and its checked-out branch. */
  rootId: string;
  branch: string;
  plan: PullRequestPlan;
  onClose: () => void;
}

/** `names` with `name` added or taken off. */
const toggled = (names: string[], name: string, on: boolean) => (on ? [...names, name] : names.filter((n) => n !== name));

/** Shows what the pull request carries and asks what it should say, then pushes (when needed) and opens it. */
export function CreatePullRequestDialog({ rootId, branch, plan, onClose }: CreatePullRequestDialogProps) {
  const createPullRequest = useGit((s) => s.createPullRequest);
  const loadPulls = usePulls((s) => s.load);
  const forge = useForge(rootId);
  const me = useMe(rootId);
  const uncommitted = useGitProject(rootId).working.length;
  // Kept after closing, until the pull request is open.
  const [title, setTitle] = useDraft(`create:${rootId}:${branch}:title`, plan.title);
  const [body, setBody] = useDraft(`create:${rootId}:${branch}:body`);
  const [base, setBase] = useState(plan.base);
  const [draft, setDraft] = useState(false);
  const [reviewers, setReviewers] = useState<string[]>([]);
  const [assignees, setAssignees] = useState<string[]>([]);
  const [labels, setLabels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const options = usePullOptions(rootId);
  const optionsError = options.error?.message ?? null;
  const compared = useBranchChanges(rootId, branch, base);

  const disabled = !title.trim() || compared?.changes?.commits === 0;

  const submit = async () => {
    if (disabled || busy) return;
    setBusy(true);
    const ok = await createPullRequest(rootId, branch, { title, body, base, draft, reviewers, assignees, labels });
    // Also after a failure: it may say the branch already has one.
    void loadPulls(rootId, branch, true);
    setBusy(false);
    if (!ok) return;
    setTitle(null);
    setBody(null);
    onClose();
  };

  const onEnter = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit();
  };

  const colorOf = (name: string) => options.data?.labels.find((l) => l.name === name)?.color ?? "888888";

  return (
    <ConfirmDialog
      wide
      busy={busy}
      confirmDisabled={disabled}
      title={`Create ${forge.noun}`}
      confirmLabel={`${plan.needsPush ? "Push and create" : "Create"}${draft ? " draft" : ""}`}
      footer={
        <label className="dialog-toggle">
          Draft
          <Switch label="Draft" checked={draft} disabled={busy} onChange={setDraft} />
        </label>
      }
      onConfirm={() => void submit()}
      onClose={onClose}
    >
      <div className="pr-summary">
        <div className="pr-summary-row">
          <GitBranch size={14} />
          <span className="truncate">{branch}</span>
          <ArrowRight size={13} />
          <BasePicker
            value={base}
            branches={options.data?.branches.filter((b) => b !== branch) ?? null}
            error={optionsError}
            disabled={busy}
            onPick={setBase}
          />
        </div>
        <div className="pr-summary-row text-2" aria-live="polite">
          <Changes base={base} compared={compared} />
        </div>
        {uncommitted > 0 && (
          <div className="pr-summary-row text-3">
            {plural(uncommitted, "uncommitted file")} won't be included
          </div>
        )}
      </div>
      <label className="field">
        Title
        <input
          autoFocus
          type="text"
          value={title}
          disabled={busy}
          onChange={(e) => setTitle(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={onEnter}
        />
      </label>
      {/* Not a label: a click on it would press the first toolbar button. */}
      <div className="field">
        Description
        <MarkdownEditor
          label="Description"
          value={body}
          placeholder="What changed and why"
          disabled={busy}
          onChange={setBody}
          onKeyDown={(e) => e.metaKey && onEnter(e)}
        />
      </div>
      <div className="pull-fields">
        <PullField
          label="Reviewers"
          placeholder="Find a reviewer"
          // Who opens it is not asked to review it.
          options={peopleOptions(options.data?.people, me, [me])}
          error={optionsError}
          selected={reviewers}
          allowOther
          disabled={busy}
          onToggle={(name, on) => setReviewers((names) => toggled(names, name, on))}
        >
          {reviewers.map((name) => (
            <Person key={name} name={name} url={forge.avatar(name)} onRemove={() => setReviewers((names) => toggled(names, name, false))} />
          ))}
        </PullField>
        <PullField
          label="Assignees"
          placeholder="Find someone to assign"
          options={peopleOptions(options.data?.people, me)}
          error={optionsError}
          selected={assignees}
          allowOther
          disabled={busy}
          onToggle={(name, on) => setAssignees((names) => toggled(names, name, on))}
        >
          {assignees.map((name) => (
            <Person key={name} name={name} url={forge.avatar(name)} onRemove={() => setAssignees((names) => toggled(names, name, false))} />
          ))}
        </PullField>
        <PullField
          label="Labels"
          placeholder="Find a label"
          options={options.data?.labels ?? null}
          error={optionsError}
          selected={labels}
          disabled={busy}
          onToggle={(name, on) => setLabels((names) => toggled(names, name, on))}
        >
          {labels.map((name) => (
            <LabelChip
              key={name}
              name={name}
              color={colorOf(name)}
              onRemove={() => setLabels((names) => toggled(names, name, false))}
            />
          ))}
        </PullField>
      </div>
    </ConfirmDialog>
  );
}

interface Compared {
  base: string;
  /** Null when the two can't be compared on this machine. */
  changes: BranchChanges | null;
}

/** What `branch` has over `base`; null while it is read. */
function useBranchChanges(rootId: string, branch: string, base: string): Compared | null {
  const [compared, setCompared] = useState<Compared | null>(null);

  useEffect(() => {
    let current = true;
    const show = (changes: BranchChanges | null) => current && setCompared({ base, changes });
    // A name git doesn't know is refused: there is nothing to compare with.
    gitBranchChanges(rootId, branch, base).then(show, () => show(null));
    return () => {
      current = false;
    };
  }, [rootId, branch, base]);

  return compared?.base === base ? compared : null;
}

function Changes({ base, compared }: { base: string; compared: Compared | null }) {
  if (!compared) return "Comparing…";
  const { changes } = compared;
  if (!changes) return `Can't compare with ${base} on this Mac`;
  if (changes.commits === 0) return `No commits over ${base}`;
  return (
    <>
      <span>{plural(changes.commits, "commit")}</span>
      <span>{plural(changes.files, "changed file")}</span>
      <span className="stat">
        <span className="add">+{changes.additions}</span>
        <span className="del">−{changes.deletions}</span>
      </span>
    </>
  );
}
