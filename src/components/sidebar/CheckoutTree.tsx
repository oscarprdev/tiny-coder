import { useEffect, useState } from "react";
import { Ellipsis, FolderOpen, Plus, SquarePen, Trash2 } from "lucide-react";
import { revealInFinder } from "../../lib/commands";
import type { ThreadSummary, Worktree } from "../../lib/types";
import { useGit, useGitProject } from "../../store/git";
import { reportError } from "../../store/toasts";
import { useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { RemoveWorktreeDialog } from "./RemoveWorktreeDialog";
import { ThreadRow } from "./ThreadRow";

interface CheckoutThreadsProps {
  projectId: string;
  /** Null for the project folder itself. */
  worktreeId: string | null;
  /** Visible threads, newest first. */
  threads: ThreadSummary[];
  /** Depth of the row this hangs under; thread labels line up with that row's label. */
  depth: number;
}

/**
 * The threads of one folder (a project folder or a worktree). A folder has a single checked-out
 * branch that all its threads work on, so each row shows it as a small grey tag.
 */
export function CheckoutThreads({ projectId, worktreeId, threads, depth }: CheckoutThreadsProps) {
  const rootId = worktreeId ?? projectId;
  const git = useGitProject(rootId);
  const refresh = useGit((s) => s.refresh);
  const branch = git.overview?.branch ?? null;

  useEffect(() => {
    if (!git.loadedAt) void refresh(rootId);
  }, [rootId, git.loadedAt, refresh]);

  return (
    <>
      {threads.map((thread) => (
        <div key={thread.id} className="tree-item">
          <ThreadRow thread={thread} depth={depth} branch={branch} />
        </div>
      ))}
    </>
  );
}

interface WorktreeGroupProps {
  worktree: Worktree;
  threads: ThreadSummary[];
  forceOpen: boolean;
}

/** A worktree under its project and its threads; the tree lines stand in for an icon. */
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
      <div className="tree-item is-worktree">
        <div
          className={`sidebar-row hover-item worktree-row${isActive ? " is-selected" : ""}`}
          onClick={() => {
            selectWorktree(worktree.id);
            toggleGroup(worktree.id);
          }}
          onContextMenu={(e) => menu.openAt(e, "pointer")}
          title={worktree.path}
        >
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
          <div className="tree">
            <CheckoutThreads
              projectId={worktree.projectId}
              worktreeId={worktree.id}
              threads={threads}
              depth={1}
            />
          </div>
        )}
      </div>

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
