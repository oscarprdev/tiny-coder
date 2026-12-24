import { useRef, useState } from "react";
import { CircleCheck, Ellipsis, Pencil, Trash2 } from "lucide-react";
import type { ThreadSummary } from "../../lib/types";
import { useComposerDrafts } from "../../store/composerDrafts";
import { useUi } from "../../store/ui";
import { isWorking, useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { depthStyle } from "./depth";
import { useRowTooltip } from "./useRowTooltip";

interface ThreadRowProps {
  thread: ThreadSummary;
  /** Its folder's branch, for the tooltip. */
  branch: string | null;
  /** The depth of the row the thread sits under; its label lines up with that row's label. */
  depth: number;
}

export function ThreadRow({ thread, branch, depth }: ThreadRowProps) {
  const inThreadView = useUi((s) => s.mainView === "thread");
  const isActive = useWorkspace((s) => s.activeThreadId === thread.id) && inThreadView;
  const working = useWorkspace((s) => isWorking(s, thread.id));
  const finished = useWorkspace((s) => s.finished[thread.id] ?? false);
  // Text typed in this thread's composer and not sent, while another thread is open.
  const draft = useComposerDrafts((s) => (isActive ? "" : (s.text[thread.id] ?? "").trim()));
  const selectThread = useWorkspace((s) => s.selectThread);
  const renameThread = useWorkspace((s) => s.renameThread);
  const deleteThread = useWorkspace((s) => s.deleteThread);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const menu = useMenuAnchor();
  const tip = useRowTooltip(branch, editing || menu.anchor !== null);

  const commitRename = (value: string) => {
    setEditing(false);
    const title = value.trim();
    if (title && title !== thread.title) void renameThread(thread.id, title);
  };

  const closeMenu = () => {
    menu.close();
    setConfirmDelete(false);
  };

  return (
    <>
      <div
        className={`sidebar-row hover-item thread-row${isActive ? " is-selected" : ""}${draft ? " has-draft" : ""}`}
        style={depthStyle(depth)}
        {...tip.row}
        onClick={() => void selectThread(thread.id)}
        onDoubleClick={() => setEditing(true)}
        onContextMenu={(e) => menu.openAt(e, "pointer")}
      >
        {editing ? (
          <input
            ref={inputRef}
            className="row-input"
            autoFocus
            defaultValue={thread.title}
            onClick={(e) => e.stopPropagation()}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => commitRename(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRename(e.currentTarget.value);
              if (e.key === "Escape") setEditing(false);
            }}
          />
        ) : (
          <>
            <span className="row-label">
              {draft ? <span className="row-draft-tag">Draft: </span> : null}
              {thread.title}
            </span>
          </>
        )}
        {/* Where the actions appear on hover: a spinner while the agent works, a tick once it is done. */}
        {!editing && working && (
          <span className="row-status">
            <Spinner size={12} />
          </span>
        )}
        {!editing && !working && finished && (
          <span className="row-status is-done" role="img" aria-label="Finished">
            <CircleCheck size={13} />
          </span>
        )}
        {!editing && (
          <div className="row-actions" {...tip.actions}>
            <IconButton label="More" size="sm" onClick={(e) => menu.openAt(e)}>
              <Ellipsis size={14} />
            </IconButton>
          </div>
        )}
      </div>
      {tip.tooltip}

      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={closeMenu}>
          <MenuItem
            icon={<Pencil size={14} />}
            label="Rename"
            onSelect={() => {
              closeMenu();
              setEditing(true);
            }}
          />
          <MenuSeparator />
          <MenuItem
            icon={<Trash2 size={14} />}
            label={confirmDelete ? "Confirm delete" : "Delete"}
            danger
            onSelect={() => {
              if (!confirmDelete) return setConfirmDelete(true);
              closeMenu();
              void deleteThread(thread.id);
            }}
          />
        </Menu>
      )}
    </>
  );
}
