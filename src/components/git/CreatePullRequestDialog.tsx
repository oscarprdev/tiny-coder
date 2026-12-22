import { useEffect, useState, type KeyboardEvent } from "react";
import { ArrowRight, GitBranch } from "lucide-react";
import { gitBranchChanges } from "../../lib/commands";
import type { BranchChanges, PullRequestPlan } from "../../lib/types";
import { useGit, useGitProject } from "../../store/git";
import { usePulls } from "../../store/pulls";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Switch } from "../ui/Switch";
import { plural } from "./GitActionDialog";
import { MarkdownEditor } from "./MarkdownEditor";

/** How long typing a base branch rests before it is compared. */
const COMPARE_DELAY = 300;

interface CreatePullRequestDialogProps {
  /** The project or worktree folder, and its checked-out branch. */
  rootId: string;
  branch: string;
  plan: PullRequestPlan;
  onClose: () => void;
}

/** Shows what the pull request carries and asks what it should say, then pushes (when needed) and opens it. */
export function CreatePullRequestDialog({ rootId, branch, plan, onClose }: CreatePullRequestDialogProps) {
  const createPullRequest = useGit((s) => s.createPullRequest);
  const loadPulls = usePulls((s) => s.load);
  const uncommitted = useGitProject(rootId).working.length;
  const [title, setTitle] = useState(plan.title);
  const [body, setBody] = useState("");
  const [base, setBase] = useState(plan.base);
  const [draft, setDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const compared = useBranchChanges(rootId, branch, base.trim(), base === plan.base ? 0 : COMPARE_DELAY);

  const disabled = !title.trim() || !base.trim() || compared?.changes?.commits === 0;

  const submit = async () => {
    if (disabled || busy) return;
    setBusy(true);
    const ok = await createPullRequest(rootId, branch, { title, body, base, draft });
    // Also after a failure: it may say the branch already has one.
    void loadPulls(rootId, branch, true);
    setBusy(false);
    if (ok) onClose();
  };

  const onEnter = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit();
  };

  return (
    <ConfirmDialog
      wide
      busy={busy}
      confirmDisabled={disabled}
      title="Create pull request"
      confirmLabel={plan.needsPush ? "Push and create" : "Create"}
      onConfirm={() => void submit()}
      onClose={onClose}
    >
      <div className="pr-summary">
        <div className="pr-summary-row">
          <GitBranch size={14} />
          <span className="truncate">{branch}</span>
          <ArrowRight size={13} />
          <span className="truncate">{base.trim() || "…"}</span>
        </div>
        <div className="pr-summary-row text-2" aria-live="polite">
          <Changes base={base.trim()} compared={compared} />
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
      <label className="field">
        Base branch
        <input type="text" value={base} disabled={busy} onChange={(e) => setBase(e.target.value)} onKeyDown={onEnter} />
      </label>
      <label className="dialog-toggle">
        <span>Draft</span>
        <Switch label="Draft" checked={draft} disabled={busy} onChange={setDraft} />
      </label>
    </ConfirmDialog>
  );
}

interface Compared {
  base: string;
  /** Null when the two can't be compared on this machine. */
  changes: BranchChanges | null;
}

/** What `branch` has over `base`; null while it is read. */
function useBranchChanges(rootId: string, branch: string, base: string, delay: number): Compared | null {
  const [compared, setCompared] = useState<Compared | null>(null);

  useEffect(() => {
    if (!base) return;
    let current = true;
    const show = (changes: BranchChanges | null) => current && setCompared({ base, changes });
    const timer = window.setTimeout(() => {
      // A half-typed name is refused: there is nothing to compare with yet.
      gitBranchChanges(rootId, branch, base).then(show, () => show(null));
    }, delay);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [rootId, branch, base, delay]);

  return compared?.base === base ? compared : null;
}

function Changes({ base, compared }: { base: string; compared: Compared | null }) {
  if (!base) return "Choose a base branch";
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
