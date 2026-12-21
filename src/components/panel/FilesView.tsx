import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Edit2, FilePlus, FileText, Folder, FolderOpen, FolderPlus, RefreshCw, RotateCcw, Save, X } from "lucide-react";
import { createFile, createFolder, deletePath, listDir, readFile, renamePath, revealInFinder, writeFile } from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import type { DirEntry, FileContent, Project } from "../../lib/types";
import { scheduleGitRefresh } from "../../store/git";
import { reportError, useToasts } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { ErrorBoundary } from "../ui/ErrorBoundary";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { CodeEditor } from "./CodeEditor";

function ancestors(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

export function FilesView({ project }: { project: Project }) {
  const selected = useUi((s) => s.selectedFile[project.id] ?? null);
  const selectFile = useUi((s) => s.selectFile);
  const [dirs, setDirs] = useState<Record<string, DirEntry[]>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [createDialog, setCreateDialog] = useState<{ parent: string; type: "file" | "folder"; name: string } | null>(null);
  const [renameDialog, setRenameDialog] = useState<{ path: string; name: string } | null>(null);

  const loadDir = useCallback(
    async (path: string) => {
      try {
        const entries = await listDir(project.id, path);
        setDirs((d) => ({ ...d, [path]: entries }));
      } catch (e) {
        reportError(e);
      }
    },
    [project.id],
  );

  // Reset the tree when the project changes.
  useEffect(() => {
    setDirs({});
    setOpen({});
    void loadDir("");
  }, [loadDir]);

  // Reveal a file selected from elsewhere (e.g. the Changes tab).
  useEffect(() => {
    if (!selected) return;
    const parents = ancestors(selected);
    setOpen((o) => ({ ...o, ...Object.fromEntries(parents.map((p) => [p, true])) }));
    for (const p of parents) void loadDir(p);
  }, [selected, loadDir]);

  const toggleDir = (path: string) => {
    const next = !open[path];
    setOpen((o) => ({ ...o, [path]: next }));
    if (next && !dirs[path]) void loadDir(path);
  };

  const reload = () => {
    const openDirs = ["", ...Object.keys(open).filter((p) => open[p])];
    for (const p of openDirs) void loadDir(p);
  };

  const doCreate = async (parent: string, type: "file" | "folder", name: string) => {
    const path = parent ? `${parent}/${name}` : name;
    try {
      if (type === "file") await createFile(project.id, path);
      else await createFolder(project.id, path);
      if (parent) setOpen((o) => ({ ...o, [parent]: true }));
      void loadDir(parent);
      if (type === "file") selectFile(project.id, path);
      useToasts.getState().show(`Created ${type}`);
    } catch (e) {
      reportError(e);
    }
  };

  const doRename = async (oldPath: string, newName: string) => {
    const parts = oldPath.split("/");
    const parent = parts.slice(0, -1).join("/");
    const newPath = parent ? `${parent}/${newName}` : newName;
    try {
      await renamePath(project.id, oldPath, newPath);
      // Keep the open file selected when it, or a folder above it, was renamed.
      if (selected === oldPath) selectFile(project.id, newPath);
      else if (selected?.startsWith(`${oldPath}/`)) selectFile(project.id, newPath + selected.slice(oldPath.length));
      void loadDir(parent);
      useToasts.getState().show("Renamed");
    } catch (e) {
      reportError(e);
    }
  };

  const doDelete = async (path: string) => {
    const parent = path.split("/").slice(0, -1).join("/");
    try {
      await deletePath(project.id, path);
      if (selected === path || selected?.startsWith(`${path}/`)) selectFile(project.id, null);
      void loadDir(parent);
      useToasts.getState().show("Deleted");
    } catch (e) {
      reportError(e);
    }
  };

  return (
    <div className="files">
      <div className="files-tree">
        <div className="files-tree-head">
          <span className="truncate">{project.name}</span>
          <div className="files-tree-actions">
            <IconButton label="New file" size="sm" onClick={() => setCreateDialog({ parent: "", type: "file", name: "" })}>
              <FilePlus size={14} />
            </IconButton>
            <IconButton label="New folder" size="sm" onClick={() => setCreateDialog({ parent: "", type: "folder", name: "" })}>
              <FolderPlus size={14} />
            </IconButton>
            <IconButton label="Reload files" size="sm" onClick={reload}>
              <RefreshCw size={13} />
            </IconButton>
          </div>
        </div>
        <div className="files-tree-scroll">
          <TreeLevel
            projectId={project.id}
            path=""
            depth={0}
            dirs={dirs}
            open={open}
            selected={selected}
            onToggle={toggleDir}
            onSelect={(p) => selectFile(project.id, p)}
            onCreateDialog={setCreateDialog}
            onRenameDialog={setRenameDialog}
            onDelete={doDelete}
          />
        </div>
      </div>
      <FileViewer projectId={project.id} path={selected} />
      {createDialog && (
        <CreateDialog
          type={createDialog.type}
          onClose={() => setCreateDialog(null)}
          onConfirm={(name) => {
            doCreate(createDialog.parent, createDialog.type, name).catch(reportError);
            setCreateDialog(null);
          }}
        />
      )}
      {renameDialog && (
        <RenameDialog
          currentName={renameDialog.path.split("/").pop() ?? ""}
          onClose={() => setRenameDialog(null)}
          onConfirm={(newName) => {
            doRename(renameDialog.path, newName).catch(reportError);
            setRenameDialog(null);
          }}
        />
      )}
    </div>
  );
}

interface TreeLevelProps {
  projectId: string;
  path: string;
  depth: number;
  dirs: Record<string, DirEntry[]>;
  open: Record<string, boolean>;
  selected: string | null;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
  onCreateDialog: (state: { parent: string; type: "file" | "folder"; name: string }) => void;
  onRenameDialog: (state: { path: string; name: string }) => void;
  onDelete: (path: string) => Promise<void>;
}

function TreeLevel({
  projectId,
  path,
  depth,
  dirs,
  open,
  selected,
  onToggle,
  onSelect,
  onCreateDialog,
  onRenameDialog,
  onDelete,
}: TreeLevelProps) {
  const entries = dirs[path];
  if (!entries) return <div className="tree-loading" style={{ paddingLeft: 12 + depth * 14 }}>…</div>;
  return (
    <>
      {entries.map((entry) => (
        <div key={entry.path}>
          <TreeRow
            entry={entry}
            depth={depth}
            isOpen={open[entry.path] ?? false}
            isSelected={selected === entry.path}
            onToggle={() => onToggle(entry.path)}
            onSelect={() => onSelect(entry.path)}
            onCreateDialog={onCreateDialog}
            onRenameDialog={onRenameDialog}
            onDelete={onDelete}
          />
          {entry.isDir && open[entry.path] && (
            <TreeLevel
              {...{
                dirs,
                open,
                selected,
                onToggle,
                onSelect,
                onCreateDialog,
                onRenameDialog,
                onDelete,
              }}
              projectId={projectId}
              path={entry.path}
              depth={depth + 1}
            />
          )}
        </div>
      ))}
    </>
  );
}

interface TreeRowProps {
  entry: DirEntry;
  depth: number;
  isOpen: boolean;
  isSelected: boolean;
  onToggle: () => void;
  onSelect: () => void;
  onCreateDialog: (state: { parent: string; type: "file" | "folder"; name: string }) => void;
  onRenameDialog: (state: { path: string; name: string }) => void;
  onDelete: (path: string) => Promise<void>;
}

function TreeRow({
  entry,
  depth,
  isOpen,
  isSelected,
  onToggle,
  onSelect,
  onCreateDialog,
  onRenameDialog,
  onDelete,
}: TreeRowProps) {
  const menu = useMenuAnchor();
  const [confirmDelete, setConfirmDelete] = useState(false);

  // New items go inside a folder, or next to a file.
  const createParent = entry.isDir ? entry.path : entry.path.split("/").slice(0, -1).join("/");

  const closeMenu = () => {
    menu.close();
    setConfirmDelete(false);
  };

  return (
    <>
      <div
        className={`tree-row${isSelected ? " is-selected" : ""}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => (entry.isDir ? onToggle() : onSelect())}
        onContextMenu={(e) => menu.openAt(e, "pointer")}
        title={entry.path}
      >
        {entry.isDir ? (
          <>
            <ChevronRight size={12} className={`chevron${isOpen ? " is-open" : ""}`} />
            {isOpen ? <FolderOpen size={14} className="text-2" /> : <Folder size={14} className="text-2" />}
          </>
        ) : (
          <>
            <span className="chevron-space" />
            <FileText size={14} className="text-3" />
          </>
        )}
        <span className="truncate">{entry.name}</span>
      </div>

      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={closeMenu}>
          <MenuItem
            icon={<FilePlus size={14} />}
            label="New file"
            onSelect={() => {
              closeMenu();
              onCreateDialog({ parent: createParent, type: "file", name: "" });
            }}
          />
          <MenuItem
            icon={<FolderPlus size={14} />}
            label="New folder"
            onSelect={() => {
              closeMenu();
              onCreateDialog({ parent: createParent, type: "folder", name: "" });
            }}
          />
          <MenuSeparator />
          <MenuItem
            icon={<Edit2 size={14} />}
            label="Rename"
            onSelect={() => {
              closeMenu();
              onRenameDialog({ path: entry.path, name: entry.name });
            }}
          />
          <MenuItem
            icon={<X size={14} />}
            label={confirmDelete ? "Click again to delete" : "Delete"}
            danger
            onSelect={() => {
              if (!confirmDelete) return setConfirmDelete(true);
              void onDelete(entry.path);
              closeMenu();
            }}
          />
        </Menu>
      )}
    </>
  );
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Unsaved edits survive switching files; keyed by project and path. */
const drafts = new Map<string, string>();

interface FileViewerProps {
  projectId: string;
  path: string | null;
}

function FileViewer({ projectId, path }: FileViewerProps) {
  const [file, setFile] = useState<FileContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const draftKey = path ? `${projectId}:${path}` : null;

  useEffect(() => {
    setFile(null);
    setError(null);
    setContent("");
    if (!path || !draftKey) return;
    let cancelled = false;
    readFile(projectId, path)
      .then((f) => {
        if (cancelled) return;
        setFile(f);
        setContent(drafts.get(draftKey) ?? f.content);
      })
      .catch((e) => !cancelled && setError(toAppError(e).message));
    return () => {
      cancelled = true;
    };
  }, [projectId, path, draftKey]);

  // Saving a truncated or non-UTF-8 file would overwrite it with a damaged copy.
  const readOnlyReason = !file
    ? null
    : file.truncated
      ? "Only the first 1 MB is loaded, so this file is read-only."
      : file.content.includes("�")
        ? "This file isn't valid UTF-8, so it is read-only."
        : null;
  const dirty = file !== null && content !== file.content;

  const change = (next: string) => {
    setContent(next);
    if (!draftKey || !file) return;
    if (next === file.content) drafts.delete(draftKey);
    else drafts.set(draftKey, next);
  };

  const revert = () => {
    if (file) change(file.content);
  };

  const save = async () => {
    if (!path || !draftKey || !file || !dirty || readOnlyReason || saving) return;
    const text = content;
    setSaving(true);
    try {
      await writeFile(projectId, path, text);
      drafts.delete(draftKey);
      setFile({ ...file, content: text, size: new TextEncoder().encode(text).length });
      scheduleGitRefresh(projectId, 400);
    } catch (e) {
      reportError(e);
    } finally {
      setSaving(false);
    }
  };

  if (!path) return <div className="file-viewer panel-empty">Select a file to view it.</div>;

  return (
    <div className="file-viewer">
      <div className="file-viewer-head">
        <FileText size={14} className="text-2" />
        <span className="truncate" title={path}>
          {path}
        </span>
        {dirty && <span className="unsaved-dot" title="Unsaved changes" aria-label="Unsaved changes" />}
        <div className="flex-1" />
        {file && !dirty && <span className="text-3">{formatSize(file.size)}</span>}
        {dirty && (
          <>
            <IconButton label="Discard changes" size="sm" onClick={revert} disabled={saving}>
              <RotateCcw size={13} />
            </IconButton>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void save()} disabled={saving}>
              <Save size={12} />
              Save
              <kbd>⌘S</kbd>
            </button>
          </>
        )}
        <IconButton label="Reveal in Finder" size="sm" onClick={() => revealInFinder(projectId, path).catch(reportError)}>
          <FolderOpen size={13} />
        </IconButton>
      </div>
      {readOnlyReason && <div className="diff-note">{readOnlyReason}</div>}
      {error ? (
        <div className="panel-empty">{error}</div>
      ) : !file ? (
        <div className="panel-empty">Loading…</div>
      ) : file.binary ? (
        <div className="panel-empty">Binary file not shown</div>
      ) : (
        <ErrorBoundary key={path}>
          <CodeEditor path={path} value={content} readOnly={readOnlyReason !== null} onChange={change} onSave={() => void save()} />
        </ErrorBoundary>
      )}
    </div>
  );
}

interface CreateDialogProps {
  type: "file" | "folder";
  onClose: () => void;
  onConfirm: (name: string) => void;
}

function CreateDialog({ type, onClose, onConfirm }: CreateDialogProps) {
  const [name, setName] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h3>Create {type}</h3>
        <input
          ref={inputRef}
          type="text"
          placeholder={`${type} name`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && name.trim()) onConfirm(name.trim());
            if (e.key === "Escape") onClose();
          }}
        />
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={() => name.trim() && onConfirm(name.trim())} disabled={!name.trim()}>
            Create
          </button>
        </div>
      </div>
    </div>
  );
}

interface RenameDialogProps {
  currentName: string;
  onClose: () => void;
  onConfirm: (name: string) => void;
}

function RenameDialog({ currentName, onClose, onConfirm }: RenameDialogProps) {
  const [name, setName] = useState(currentName);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h3>Rename</h3>
        <input
          ref={inputRef}
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && name.trim()) onConfirm(name.trim());
            if (e.key === "Escape") onClose();
          }}
        />
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={() => name.trim() && onConfirm(name.trim())} disabled={!name.trim()}>
            Rename
          </button>
        </div>
      </div>
    </div>
  );
}
