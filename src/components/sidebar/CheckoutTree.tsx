import { useEffect, useMemo, useState } from "react";
import { Ellipsis, FolderGit2, FolderOpen, GitBranch, Plus, SquarePen, Trash2 } from "lucide-react";
import { revealInFinder } from "../../lib/commands";
import type { ThreadSummary, Worktree } from "../../lib/types";
import { isNotRepo, useGit, useGitProject } from "../../store/git";
import { reportError } from "../../store/toasts";
import { branchKey, isBranchActive, useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { GitActionDialog, GitActionMenuItems, type GitActionKind } from "../git/GitActionDialog";
import { depthStyle } from "./depth";
import { RemoveWorktreeDialog } from "./RemoveWorktreeDialog";
import { ThreadRow } from "./ThreadRow";

interface CheckoutThreadsProps {
  projectId: string;
  /** Null for the project folder itself. */
  worktreeId: string | null;
  /** Visible threads, newest first. */
  threads: ThreadSummary[];
  /** Depth of the row this hangs under. Branch rows sit one level below it. */
  depth: number;
  /** Searching or in the Done view: show only what matches. */
  forceOpen: boolean;
}

/** The threads of one checkout (a project folder or a worktree), grouped under their branches. */
export function CheckoutThreads({ projectId, worktreeId, threads, depth, forceOpen }: CheckoutThreadsProps) {
  const rootId = worktreeId ?? projectId;
  const git = useGitProject(rootId);
  const refresh = useGit((s) => s.refresh);
  const noGit = isNotRepo(git);
  const head = git.overview?.branch ?? null;

  useEffect(() => {
    if (!git.loadedAt) void refresh(rootId);
  }, [rootId, git.loadedAt, refresh]);

  const { branches, loose } = useMemo(() => {
    if (noGit) return { branches: [], loose: threads };
    const byBranch = new Map<string, ThreadSummary[]>();
    const loose: ThreadSummary[] = [];
    for (const t of threads) {
      if (!t.branch) loose.push(t);
      else byBranch.set(t.branch, [...(byBranch.get(t.branch) ?? []), t]);
    }
    // The checked-out branch always shows, so you can see where the checkout is.
    if (head && !forceOpen && !byBranch.has(head)) byBranch.set(head, []);
    const branches = [...byBranch.entries()].sort(([a, at], [b, bt]) =>
      a === head ? -1 : b === head ? 1 : (bt[0]?.updatedAt ?? 0) - (at[0]?.updatedAt ?? 0),
    );
    return { branches, loose };
  }, [threads, noGit, head, forceOpen]);

  return (
    <>
      {branches.map(([branch, list]) => (
        <BranchGroup
          key={branch}
          projectId={projectId}
          worktreeId={worktreeId}
          branch={branch}
          threads={list}
          isHead={branch === head}
          depth={depth + 1}
          forceOpen={forceOpen}
        />
      ))}
      {loose.map((thread) => (
        <ThreadRow key={thread.id} thread={thread} depth={depth} />
      ))}
    </>
  );
}

interface BranchGroupProps {
  projectId: string;
  worktreeId: string | null;
  branch: string;
  threads: ThreadSummary[];
  isHead: boolean;
  depth: number;
  forceOpen: boolean;
}

function BranchGroup({ projectId, worktreeId, branch, threads, isHead, depth, forceOpen }: BranchGroupProps) {
  const key = branchKey(worktreeId ?? projectId, branch);
  const expanded = useWorkspace((s) => s.expanded[key] ?? true);
  const toggleGroup = useWorkspace((s) => s.toggleGroup);
  const selectBranch = useWorkspace((s) => s.selectBranch);
  const createThread = useWorkspace((s) => s.createThread);
  const current = useWorkspace((s) => isBranchActive(s, worktreeId ?? projectId, branch));
  // Highlighted itself only when no thread under it is open (an open thread highlights its own row).
  const bare = useWorkspace((s) => s.activeThreadId === null && isBranchActive(s, worktreeId ?? projectId, branch));
  const defaultBranch = useGitProject(worktreeId ?? projectId).overview?.defaultBranch ?? "main";
  const menu = useMenuAnchor();
  const [action, setAction] = useState<GitActionKind | null>(null);
  const open = expanded || forceOpen;
  const newThread = () => void createThread({ projectId, worktreeId, branch });

  return (
    <>
      <div
        className={`sidebar-row hover-item branch-row${bare ? " is-selected" : ""}`}
        style={depthStyle(depth)}
        // The first click opens the branch (its latest thread, on its checkout); clicking it again folds it.
        onClick={() => (current ? toggleGroup(key) : void selectBranch(worktreeId ?? projectId, branch))}
        onContextMenu={(e) => menu.openAt(e, "pointer")}
        title={isHead ? `${branch} · checked out` : branch}
      >
        <GitBranch size={15} className="row-icon" />
        <span className="row-label">{branch}</span>
        {isHead ? <span className="head-dot" role="img" aria-label="Checked out" /> : null}
        {!open && threads.length > 0 ? <span className="row-count">{threads.length}</span> : null}
        <div className="row-actions">
          <IconButton label="More" size="sm" onClick={(e) => menu.openAt(e)}>
            <Ellipsis size={14} />
          </IconButton>
          <IconButton
            label={`New thread on ${branch}`}
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              newThread();
            }}
          >
            <Plus size={14} />
          </IconButton>
        </div>
      </div>
      {open && threads.map((thread) => <ThreadRow key={thread.id} thread={thread} depth={depth} />)}

      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={menu.close} width={250}>
          <MenuItem
            icon={<SquarePen size={14} />}
            label="New thread"
            onSelect={() => {
              menu.close();
              newThread();
            }}
          />
          <MenuSeparator />
          <GitActionMenuItems
            checkedOut={isHead}
            rebaseTarget={`origin/${defaultBranch}`}
            onPick={(kind) => {
              menu.close();
              setAction(kind);
            }}
          />
          <MenuSeparator />
          <MenuItem
            icon={<Trash2 size={14} />}
            label="Delete branch"
            hint={isHead ? "Checked out" : undefined}
            danger
            disabled={isHead}
            onSelect={() => {
              menu.close();
              setAction("delete");
            }}
          />
        </Menu>
      )}
      {action && <GitActionDialog kind={action} target={{ projectId, worktreeId, branch }} onClose={() => setAction(null)} />}
    </>
  );
}

interface WorktreeGroupProps {
  worktree: Worktree;
  threads: ThreadSummary[];
  forceOpen: boolean;
}

/** A worktree under its project: its own branches and threads. */
export function WorktreeGroup({ worktree, threads, forceOpen }: WorktreeGroupProps) {
  const expanded = useWorkspace((s) => s.expanded[worktree.id] ?? true);
  const isActive = useWorkspace((s) => s.activeWorktreeId === worktree.id && s.activeThreadId === null);
  const activeCount = useWorkspace((s) => s.threads.filter((t) => t.worktreeId === worktree.id && t.status === "active").length);
  const selectWorktree = useWorkspace((s) => s.selectWorktree);
  const toggleGroup = useWorkspace((s) => s.toggleGroup);
  const createThread = useWorkspace((s) => s.createThread);
  const menu = useMenuAnchor();
  const [removing, setRemoving] = useState(false);
  const open = expanded || forceOpen;
  const newThread = () => void createThread({ projectId: worktree.projectId, worktreeId: worktree.id });

  return (
    <>
      <div
        className={`sidebar-row hover-item worktree-row${isActive ? " is-selected" : ""}`}
        style={depthStyle(1)}
        onClick={() => {
          selectWorktree(worktree.id);
          toggleGroup(worktree.id);
        }}
        onContextMenu={(e) => menu.openAt(e, "pointer")}
        title={worktree.path}
      >
        <FolderGit2 size={16} className="row-icon" />
        <span className="row-label">{worktree.name}</span>
        {!open && activeCount > 0 ? <span className="row-count">{activeCount}</span> : null}
        <div className="row-actions">
          <IconButton label="More" size="sm" onClick={(e) => menu.openAt(e)}>
            <Ellipsis size={14} />
          </IconButton>
          <IconButton
            label={`New thread in ${worktree.name}`}
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              newThread();
            }}
          >
            <Plus size={14} />
          </IconButton>
        </div>
      </div>

      {open && (
        <CheckoutThreads
          projectId={worktree.projectId}
          worktreeId={worktree.id}
          threads={threads}
          depth={1}
          forceOpen={forceOpen}
        />
      )}

      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={menu.close}>
          <MenuItem
            icon={<SquarePen size={14} />}
            label="New thread"
            onSelect={() => {
              menu.close();
              newThread();
            }}
          />
          <MenuItem
            icon={<FolderOpen size={14} />}
            label="Show in Finder"
            onSelect={() => {
              menu.close();
              revealInFinder(worktree.id, "").catch(reportError);
            }}
          />
          <MenuSeparator />
          <MenuItem
            icon={<Trash2 size={14} />}
            label="Remove worktree"
            danger
            onSelect={() => {
              menu.close();
              setRemoving(true);
            }}
          />
        </Menu>
      )}
      {removing && <RemoveWorktreeDialog worktree={worktree} onClose={() => setRemoving(false)} />}
    </>
  );
}
