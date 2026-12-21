import { useRef, useState } from "react";
import { Archive, ArchiveRestore, Ellipsis, Pencil, Trash2 } from "lucide-react";
import type { ThreadSummary } from "../../lib/types";
import { useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { depthStyle } from "./depth";

interface ThreadRowProps {
  thread: ThreadSummary;
  /** The depth of the row the thread sits under; its label lines up with that row's label. */
  depth: number;
  /** The branch the thread's folder has checked out, shown as a small grey tag. */
  branch?: string | null;
}

export function ThreadRow({ thread, depth, branch }: ThreadRowProps) {
  const isActive = useWorkspace((s) => s.activeThreadId === thread.id);
  const sending = useWorkspace((s) => s.sending[thread.id] ?? false);
  const selectThread = useWorkspace((s) => s.selectThread);
  const renameThread = useWorkspace((s) => s.renameThread);
  const setThreadStatus = useWorkspace((s) => s.setThreadStatus);
  const deleteThread = useWorkspace((s) => s.deleteThread);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const menu = useMenuAnchor();
  const done = thread.status === "done";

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
        className={`sidebar-row hover-item thread-row${isActive ? " is-selected" : ""}${done ? " is-done" : ""}`}
        style={depthStyle(depth)}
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
            <span className="row-label">{thread.title}</span>
            {branch ? <span className="row-branch">{branch}</span> : null}
          </>
        )}
        {sending ? <Spinner size={13} className="spinner-dot" /> : null}
        {!editing && (
          <div className="row-actions">
            <IconButton
              label={done ? "Reopen" : "Mark done"}
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                void setThreadStatus(thread.id, done ? "active" : "done");
              }}
            >
              {done ? <ArchiveRestore size={14} /> : <Archive size={14} />}
            </IconButton>
            <IconButton label="More" size="sm" onClick={(e) => menu.openAt(e)}>
              <Ellipsis size={14} />
            </IconButton>
          </div>
        )}
      </div>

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
          <MenuItem
            icon={done ? <ArchiveRestore size={14} /> : <Archive size={14} />}
            label={done ? "Reopen" : "Mark done"}
            onSelect={() => {
              closeMenu();
              void setThreadStatus(thread.id, done ? "active" : "done");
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
