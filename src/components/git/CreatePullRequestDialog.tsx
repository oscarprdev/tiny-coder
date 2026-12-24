import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowRight, GitBranch } from "lucide-react";
import { gitBranchChanges } from "../../lib/commands";
import type { BranchChanges, PullRequestPlan } from "../../lib/types";
import { useDialogFocus } from "../../lib/useDialogFocus";
import { useEscape } from "../../lib/useEscape";
import { useGit, useGitProject } from "../../store/git";
import { useForge, useMe } from "../../store/forge";
import { useDraft } from "../../store/pullDrafts";
import { usePulls } from "../../store/pulls";
import { BasePicker, LabelChip, peopleOptions, Person, PullField, usePullOptions } from "../pulls/PullFields";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { FadeScroll } from "../ui/FadeScroll";
import { Switch } from "../ui/Switch";
import { plural } from "./GitActionDialog";
import { MarkdownEditor } from "./MarkdownEditor";

interface CreatePullRequestProps {
  /** The project or worktree folder, and its checked-out branch. */
  rootId: string;
  branch: string;
  plan: PullRequestPlan;
  onClose: () => void;
}

/** `names` with `name` added or taken off. */
const toggled = (names: string[], name: string, on: boolean) => (on ? [...names, name] : names.filter((n) => n !== name));

/** What is picked for it, next to its title and text. */
interface Picks {
  base: string;
  draft: boolean;
  reviewers: string[];
  assignees: string[];
  labels: string[];
}

/** What is filled in, and what opens it: pushes (when needed), then creates it. */
function useCreatePullRequest({ rootId, branch, plan, onClose }: CreatePullRequestProps) {
  const createPullRequest = useGit((s) => s.createPullRequest);
  const loadPulls = usePulls((s) => s.load);
  const forge = useForge(rootId);
  const me = useMe(rootId);
  const uncommitted = useGitProject(rootId).working.length;
  // Kept after closing, until the pull request is open.
  const [title, setTitle] = useDraft(`create:${rootId}:${branch}:title`, plan.title);
  const [body, setBody] = useDraft(`create:${rootId}:${branch}:body`);
  const [saved, save] = useDraft(`create:${rootId}:${branch}:picks`, "{}");
  const picked = useMemo(() => JSON.parse(saved) as Partial<Picks>, [saved]);
  const pick = (change: Partial<Picks>) => save(JSON.stringify({ ...picked, ...change }));
  const { base = plan.base, draft = false, reviewers = [], assignees = [], labels = [] } = picked;
  // Kept per folder: it goes on with the form closed.
  const running = useGit((s) => s.running[rootId] ?? null);
  const setRunning = useGit((s) => s.setRunning);
  const busy = running === "create";
  const options = usePullOptions(rootId);
  const compared = useBranchChanges(rootId, branch, base);

  const disabled = !title.trim() || compared?.changes?.commits === 0 || (running !== null && !busy);

  const submit = async () => {
    if (disabled || busy) return;
    setRunning(rootId, "create");
    const ok = await createPullRequest(rootId, branch, { title, body, base, draft, reviewers, assignees, labels });
    // Also after a failure: it may say the branch already has one.
    void loadPulls(rootId, branch, true);
    setRunning(rootId, null);
    if (!ok) return;
    setTitle(null);
    setBody(null);
    save(null);
    onClose();
  };

  return {
    branch,
    forge,
    me,
    uncommitted,
    title,
    setTitle,
    body,
    setBody,
    base,
    draft,
    reviewers,
    assignees,
    labels,
    pick,
    busy,
    disabled,
    options,
    compared,
    submit,
    confirmLabel: `${plan.needsPush ? "Push and create" : "Create"}${draft ? " draft" : ""}`,
  };
}

type CreateState = ReturnType<typeof useCreatePullRequest>;

/** What the pull request carries and what it should say, in the dialog and in the island. */
function CreateFields({ create }: { create: CreateState }) {
  const { branch, forge, me, uncommitted, title, setTitle, body, setBody, base, busy, options, compared } = create;
  const { reviewers, assignees, labels, pick, submit } = create;
  const titleField = useRef<HTMLInputElement>(null);
  // Not `autoFocus`, which would scroll to show a form that is still growing.
  useEffect(() => titleField.current?.focus({ preventScroll: true }), []);
  const optionsError = options.error?.message ?? null;

  const onEnter = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit();
  };

  const colorOf = (name: string) => options.data?.labels.find((l) => l.name === name)?.color ?? "888888";

  return (
    <>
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
            onPick={(name) => pick({ base: name })}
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
          ref={titleField}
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
          onToggle={(name, on) => pick({ reviewers: toggled(reviewers, name, on) })}
        >
          {reviewers.map((name) => (
            <Person key={name} name={name} url={forge.avatar(name)} onRemove={() => pick({ reviewers: toggled(reviewers, name, false) })} />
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
          onToggle={(name, on) => pick({ assignees: toggled(assignees, name, on) })}
        >
          {assignees.map((name) => (
            <Person key={name} name={name} url={forge.avatar(name)} onRemove={() => pick({ assignees: toggled(assignees, name, false) })} />
          ))}
        </PullField>
        <PullField
          label="Labels"
          placeholder="Find a label"
          options={options.data?.labels ?? null}
          error={optionsError}
          selected={labels}
          disabled={busy}
          onToggle={(name, on) => pick({ labels: toggled(labels, name, on) })}
        >
          {labels.map((name) => (
            <LabelChip
              key={name}
              name={name}
              color={colorOf(name)}
              onRemove={() => pick({ labels: toggled(labels, name, false) })}
            />
          ))}
        </PullField>
      </div>
    </>
  );
}

function DraftSwitch({ create }: { create: CreateState }) {
  return (
    <label className="dialog-toggle">
      Draft
      <Switch label="Draft" checked={create.draft} disabled={create.busy} onChange={(draft) => create.pick({ draft })} />
    </label>
  );
}

export function CreatePullRequestDialog(props: CreatePullRequestProps) {
  const create = useCreatePullRequest(props);
  return (
    <ConfirmDialog
      wide
      busy={create.busy}
      confirmDisabled={create.disabled}
      title={`Create ${create.forge.noun}`}
      confirmLabel={create.confirmLabel}
      footer={<DraftSwitch create={create} />}
      onConfirm={() => void create.submit()}
      onClose={props.onClose}
    >
      <CreateFields create={create} />
    </ConfirmDialog>
  );
}

/** The same form, for the island over the composer. */
export function CreatePullRequestForm(props: CreatePullRequestProps) {
  const create = useCreatePullRequest(props);
  const box = useRef<HTMLDivElement>(null);
  const [writing, setWriting] = useState(false);
  useDialogFocus(box);
  // Esc in the description leaves it; the next one closes the form.
  useEscape(() => box.current?.focus({ preventScroll: true }), writing);

  return (
    <div
      ref={box}
      className="create-form"
      tabIndex={-1}
      onFocus={(e) => setWriting(e.target.matches(".md-editor textarea"))}
      onBlur={() => setWriting(false)}
    >
      <FadeScroll padding={12} top={12} className="create-fields">
        <CreateFields create={create} />
      </FadeScroll>
      <div className="create-foot">
        <DraftSwitch create={create} />
        <button type="button" className="btn btn-sm" onClick={props.onClose}>
          Cancel
        </button>
        <Button className="btn btn-sm btn-primary" busy={create.busy} disabled={create.disabled} onClick={() => void create.submit()}>
          {create.confirmLabel}
        </Button>
      </div>
    </div>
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
