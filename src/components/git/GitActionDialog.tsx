import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDownToLine, ArrowUpFromLine, GitCommitHorizontal, GitMerge, Pencil } from "lucide-react";
import { useGit, useGitProject } from "../../store/git";
import { useWorkspace } from "../../store/workspace";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { MenuItem } from "../ui/Menu";

export type GitActionKind = "commit" | "pull" | "push" | "rebase" | "rename";

/** The checked-out branch of one folder (a project folder, or a worktree when `worktreeId` is set). */
export interface GitActionTarget {
  projectId: string;
  worktreeId: string | null;
  branch: string;
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

interface MenuItemsProps {
  /** Shown in the rebase item, e.g. `origin/main`. */
  rebaseTarget: string;
  onPick: (kind: GitActionKind) => void;
}

/** The git actions on a folder's branch, as menu items. */
export function GitActionMenuItems({ rebaseTarget, onPick }: MenuItemsProps) {
  return (
    <>
      <MenuItem icon={<Pencil size={14} />} label="Rename branch" onSelect={() => onPick("rename")} />
      <MenuItem icon={<GitCommitHorizontal size={14} />} label="Commit" onSelect={() => onPick("commit")} />
      <MenuItem icon={<ArrowDownToLine size={14} />} label="Pull" onSelect={() => onPick("pull")} />
      <MenuItem icon={<ArrowUpFromLine size={14} />} label="Push" onSelect={() => onPick("push")} />
      <MenuItem icon={<GitMerge size={14} />} label={`Rebase onto ${rebaseTarget}`} onSelect={() => onPick("rebase")} />
    </>
  );
}

interface GitActionDialogProps {
  kind: GitActionKind;
  target: GitActionTarget;
  onClose: () => void;
}

/** Every git action asks first. Commit, rebase and rename also take one line of input. */
export function GitActionDialog({ kind, target, onClose }: GitActionDialogProps) {
  const { projectId, worktreeId, branch } = target;
  const rootId = worktreeId ?? projectId;
  const git = useGitProject(rootId);
  const refresh = useGit((s) => s.refresh);
  const commit = useGit((s) => s.commit);
  const pull = useGit((s) => s.pull);
  const push = useGit((s) => s.push);
  const rebase = useGit((s) => s.rebase);
  const renameBranch = useWorkspace((s) => s.renameBranch);
  const [value, setValue] = useState(() =>
    kind === "rename" ? branch : kind === "rebase" ? `origin/${git.overview?.defaultBranch ?? "main"}` : "",
  );
  const [busy, setBusy] = useState(false);

  // The commit text counts the changed files, so read them fresh.
  useEffect(() => {
    if (kind === "commit") void refresh(rootId);
  }, [kind, rootId, refresh]);

  const input = value.trim();
  const b = `“${branch}”`;
  const nothingToCommit = git.loadedAt > 0 && !git.error && git.files.length === 0;

  const run = async () => {
    setBusy(true);
    let ok = false;
    if (kind === "commit") ok = await commit(rootId, branch, input);
    else if (kind === "pull") ok = await pull(rootId, branch);
    else if (kind === "push") ok = await push(rootId, branch);
    else if (kind === "rebase") ok = await rebase(rootId, branch, input);
    else ok = await renameBranch(rootId, branch, input);
    setBusy(false);
    if (ok) onClose();
  };

  const copy: Record<GitActionKind, { title: string; body: string; confirm: string }> = {
    commit: {
      title: "Commit changes?",
      body: nothingToCommit
        ? `No changes on ${b}.`
        : `Stages ${git.files.length > 0 ? `all ${plural(git.files.length, "changed file")}` : "all changes"} on ${b} and commits them.`,
      confirm: "Commit",
    },
    pull: { title: "Pull?", body: `Fast-forwards ${b} from its upstream. It stops if the branches have diverged.`, confirm: "Pull" },
    push: { title: "Push?", body: `Pushes ${b} to origin. Sets origin/${branch} as its upstream when it has none.`, confirm: "Push" },
    rebase: { title: "Rebase?", body: `Replays ${b} on top of the target below. Conflicts abort the rebase and change nothing.`, confirm: "Rebase" },
    rename: { title: "Rename branch?", body: `Renames ${b}.`, confirm: "Rename" },
  };
  const { title, body, confirm } = copy[kind];

  const disabled =
    (kind === "commit" && (!input || nothingToCommit)) ||
    (kind === "rebase" && !input) ||
    (kind === "rename" && (!input || input === branch));
  const submit = () => {
    if (!disabled && !busy) void run();
  };

  let field: ReactNode = null;
  if (kind === "commit") {
    field = (
      <textarea
        autoFocus
        rows={3}
        value={value}
        placeholder="Commit message"
        disabled={busy}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e: KeyboardEvent) => e.key === "Enter" && e.metaKey && submit()}
      />
    );
  } else if (kind === "rebase" || kind === "rename") {
    field = (
      <input
        autoFocus
        type="text"
        value={value}
        placeholder={kind === "rebase" ? "origin/main" : "Branch name"}
        disabled={busy}
        onChange={(e) => setValue(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e: KeyboardEvent) => e.key === "Enter" && !e.nativeEvent.isComposing && submit()}
      />
    );
  }

  return (
    <ConfirmDialog busy={busy} confirmDisabled={disabled} title={title} body={body} confirmLabel={confirm} onConfirm={submit} onClose={onClose}>
      {field}
    </ConfirmDialog>
  );
}
