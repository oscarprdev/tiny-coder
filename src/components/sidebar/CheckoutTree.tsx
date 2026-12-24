import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronRight, Ellipsis, FolderOpen, GitBranch, GitMerge, SquarePen, Trash2 } from "lucide-react";
import { revealInFinder } from "../../lib/commands";
import type { ThreadSummary, Worktree } from "../../lib/types";
import { type Reorder, useReorder } from "../../lib/useReorder";
import { useForge } from "../../store/forge";
import { useGit } from "../../store/git";
import { sortBy, useOrder } from "../../store/order";
import { useMergedPull, usePulls } from "../../store/pulls";
import { useShortcutLabel } from "../../store/shortcuts";
import { reportError } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { RemoveWorktreeDialog } from "./RemoveWorktreeDialog";
import { ThreadRow } from "./ThreadRow";
import { useRowTooltip } from "./useRowTooltip";

/** Where a row sits in its list: its entrance is staggered by it when the folder opens. */
export const indexStyle = (i: number) => ({ "--i": i }) as CSSProperties;

/**
 * Children that slide open and shut. They stay mounted, clipped and inert when closed, and
 * each row fades in a little after the one above it (see `.tree-collapse` in the CSS).
 */
export function TreeCollapse({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className={`tree-collapse${open ? " is-open" : ""}`} inert={!open}>
      <div className="tree-collapse-inner">{children}</div>
    </div>
  );
}

interface CheckoutThreadsProps {
  /** The folder the threads belong to: a project or a worktree id. */
  rootId: string;
  /** The folder's branch, which each thread's tooltip says. */
  branch: string | null;
  threads: ThreadSummary[];
  /** Depth of the row this hangs under; thread labels line up with that row's label. */
  depth: number;
  /** Whether the threads can be dragged into another order (not while searching). */
  reorderable: boolean;
}

/**
 * The threads of one folder (a project folder or a worktree), each in its own tree item, in the
 * order the user gave them, else newest first. They only move among themselves.
 */
export function CheckoutThreads({ rootId, branch, threads, depth, reorderable }: CheckoutThreadsProps) {
  const saved = useOrder((s) => s.threads[rootId]);
  const setThreadOrder = useOrder((s) => s.setThreads);
  const ordered = useMemo(() => sortBy(threads, saved, true), [threads, saved]);
  const reorder = useReorder(
    ordered.map((t) => t.id),
    (ids) => setThreadOrder(rootId, ids),
    reorderable,
  );

  return (
    <>
      {ordered.map((thread, i) => (
        <div
          key={thread.id}
          ref={reorder.register(thread.id)}
          className={`tree-item${reorder.classes(thread.id)}`}
          style={indexStyle(i)}
          {...reorder.grab(thread.id)}
        >
          <ThreadRow thread={thread} branch={branch} depth={depth} />
        </div>
      ))}
    </>
  );
}

/**
 * The branch a folder (a project or a worktree) has checked out, loaded the first time it is
 * needed. Every thread in the folder works on it, so only the folder's row shows it, and its
 * threads' rows say it in their tooltip.
 */
export function useFolderBranch(rootId: string): string | null {
  const known = useGit((s) => s.byProject[rootId] !== undefined);
  const branch = useGit((s) => s.byProject[rootId]?.overview?.branch ?? null);
  const refreshOverview = useGit((s) => s.refreshOverview);

  useEffect(() => {
    if (!known) void refreshOverview(rootId);
  }, [rootId, known, refreshOverview]);

  return branch;
}

/** In the slot of a folder's row whose branch is already merged; the 3 dots take its place on hover. */
export function MergedMark({ rootId }: { rootId: string }) {
  const branch = useGit((s) => s.byProject[rootId]?.overview?.branch);
  const head = useGit((s) => s.byProject[rootId]?.overview?.headShort);
  const checkMerged = usePulls((s) => s.checkMerged);
  const merged = useMergedPull(rootId);
  const forge = useForge(rootId);

  // Another branch or a new commit asks again.
  useEffect(() => {
    if (branch) void checkMerged(rootId);
  }, [rootId, branch, head, checkMerged]);

  if (merged === null) return null;
  return (
    <span className="row-status is-merged" role="img" aria-label={`Merged in ${forge.ref(merged)}`}>
      <GitMerge size={8} strokeWidth={2.5} />
    </span>
  );
}

interface WorktreeGroupProps {
  worktree: Worktree;
  threads: ThreadSummary[];
  forceOpen: boolean;
  /** The project's worktrees, which this one moves among as a block with its threads. */
  reorder: Reorder;
  /** Position among the project's rows, for the staggered entrance. */
  index: number;
  reorderable: boolean;
}

/** A worktree under its project and after its threads, with threads of its own. */
export function WorktreeGroup({ worktree, threads, forceOpen, reorder, index, reorderable }: WorktreeGroupProps) {
  const expanded = useWorkspace((s) => s.expanded[worktree.id] ?? true);
  const inThreadView = useUi((s) => s.mainView === "thread");
  const isActive = useWorkspace((s) => s.activeWorktreeId === worktree.id && s.activeThreadId === null) && inThreadView;
  const threadCount = useWorkspace((s) => s.threads.filter((t) => t.worktreeId === worktree.id).length);
  const selectWorktree = useWorkspace((s) => s.selectWorktree);
  const toggleGroup = useWorkspace((s) => s.toggleGroup);
  const createThread = useWorkspace((s) => s.createThread);
  const branch = useFolderBranch(worktree.id);
  // ⌘N starts a thread in the active folder, so only that folder's menu names it.
  const isActiveFolder = useWorkspace((s) => s.activeWorktreeId === worktree.id);
  const newThreadKey = useShortcutLabel("newThread");
  const menu = useMenuAnchor();
  const [removing, setRemoving] = useState(false);
  const tip = useRowTooltip(branch ?? worktree.path, menu.anchor !== null);
  const open = expanded || forceOpen;
  const newThread = () => void createThread({ projectId: worktree.projectId, worktreeId: worktree.id });

  return (
    <>
      <div
        ref={reorder.register(worktree.id)}
        className={`tree-item${reorder.classes(worktree.id)}`}
        style={indexStyle(index)}
      >
        <div
          className={`sidebar-row hover-item worktree-row${isActive ? " is-selected" : ""}`}
          {...reorder.grab(worktree.id)}
          {...tip.row}
          onClick={() => {
            selectWorktree(worktree.id);
            toggleGroup(worktree.id);
          }}
          onContextMenu={(e) => menu.openAt(e, "pointer")}
        >
          <ChevronRight size={14} className={`row-icon chevron${open ? " is-open" : ""}`} />
          <GitBranch size={14} className="row-icon" />
          <span className="row-label">{worktree.name}</span>
          {branch ? <span className="row-branch">{branch}</span> : null}
          {!open && threadCount > 0 ? <span className="row-count">{threadCount}</span> : null}
          <MergedMark rootId={worktree.id} />
          <div className="row-actions" {...tip.actions}>
            <IconButton label="More" size="sm" onClick={(e) => menu.openAt(e)}>
              <Ellipsis size={14} />
            </IconButton>
          </div>
        </div>
        {tip.tooltip}

        <TreeCollapse open={open}>
          <div className="tree">
            <CheckoutThreads
              rootId={worktree.id}
              branch={branch}
              threads={threads}
              depth={1}
              reorderable={reorderable}
            />
          </div>
        </TreeCollapse>
      </div>

      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={menu.close}>
          <MenuItem
            icon={<SquarePen size={14} />}
            label="New thread"
            shortcut={isActiveFolder ? newThreadKey : undefined}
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
