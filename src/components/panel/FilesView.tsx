import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronRight,
  Clock,
  Copy,
  Edit2,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  RotateCcw,
  Save,
  X,
} from "lucide-react";
import { copyText } from "../../lib/clipboard";
import { createFile, createFolder, deletePath, listDir, readFile, renamePath, revealInFinder, writeFile } from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import type { DirEntry, FileContent, Project } from "../../lib/types";
import { scheduleGitRefresh } from "../../store/git";
import { reportError, useToasts } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { ErrorBoundary } from "../ui/ErrorBoundary";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { CodeEditor } from "./CodeEditor";

function ancestors(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

function parentOf(path: string): string {
  return path.split("/").slice(0, -1).join("/");
}

// A stable fallback: a selector that returns a fresh `[]` re-renders forever.
const NO_RECENTS: string[] = [];

export function FilesView({ project }: { project: Project }) {
  const selected = useUi((s) => s.selectedFile[project.id] ?? null);
  const selectFile = useUi((s) => s.selectFile);
  const forgetFile = useUi((s) => s.forgetFile);
  const renameRecent = useUi((s) => s.renameFile);
  const treeOpen = useUi((s) => s.filesTreeOpen);
  const toggleTree = useUi((s) => s.toggleFilesTree);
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

  // Reveal a file selected from elsewhere (e.g. the Changes tab or the recents list).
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

  /** Opens a folder and everything above it in the tree (breadcrumb clicks). */
  const openDir = (path: string) => {
    const chain = [...ancestors(path), path].filter(Boolean);
    setOpen((o) => ({ ...o, ...Object.fromEntries(chain.map((p) => [p, true])) }));
    for (const p of chain) if (!dirs[p]) void loadDir(p);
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
    const parent = parentOf(oldPath);
    const newPath = parent ? `${parent}/${newName}` : newName;
    try {
      await renamePath(project.id, oldPath, newPath);
      renameRecent(project.id, oldPath, newPath);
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
    const parent = parentOf(path);
    try {
      await deletePath(project.id, path);
      forgetFile(project.id, path);
      if (selected === path || selected?.startsWith(`${path}/`)) selectFile(project.id, null);
      void loadDir(parent);
      useToasts.getState().show("Deleted");
    } catch (e) {
      reportError(e);
    }
  };

  return (
    <div className="files">
      <FileViewer project={project} path={selected} treeOpen={treeOpen} onToggleTree={toggleTree} onOpenDir={openDir} />

      <div className={`files-tree${treeOpen ? "" : " is-collapsed"}`} inert={!treeOpen}>
        <div className="files-tree-inner">
          <div className="files-tree-head">
            <span className="truncate">Files</span>
            <div className="files-tree-actions">
              <IconButton label="New file" size="sm" onClick={() => setCreateDialog({ parent: "", type: "file", name: "" })}>
                <FilePlus size={14} />
              </IconButton>
              <IconButton label="New folder" size="sm" onClick={() => setCreateDialog({ parent: "", type: "folder", name: "" })}>
                <FolderPlus size={14} />
              </IconButton>
              <IconButton label="Reload" size="sm" onClick={reload}>
                <RefreshCw size={13} />
              </IconButton>
              <IconButton label="Hide tree" size="sm" onClick={toggleTree}>
                <PanelRightClose size={14} />
              </IconButton>
            </div>
          </div>
          <HoverList className="files-tree-scroll">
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
          </HoverList>
        </div>
      </div>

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
  const createParent = entry.isDir ? entry.path : parentOf(entry.path);

  const closeMenu = () => {
    menu.close();
    setConfirmDelete(false);
  };

  return (
    <>
      <div
        className={`tree-row hover-item${isSelected ? " is-selected" : ""}`}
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
            label={confirmDelete ? "Confirm delete" : "Delete"}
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
  project: Project;
  path: string | null;
  treeOpen: boolean;
  onToggleTree: () => void;
  onOpenDir: (path: string) => void;
}

function FileViewer({ project, path, treeOpen, onToggleTree, onOpenDir }: FileViewerProps) {
  const projectId = project.id;
  const forgetFile = useUi((s) => s.forgetFile);
  const jumpLine = useUi((s) => s.fileLine[projectId] ?? null);
  const clearFileLine = useUi((s) => s.clearFileLine);
  const onJumped = useCallback(() => clearFileLine(projectId), [clearFileLine, projectId]);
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
      .catch((e) => {
        if (cancelled) return;
        const err = toAppError(e);
        setError(err.message);
        // A recent file that was removed outside the app shouldn't linger in the list.
        if (err.kind === "notFound") forgetFile(projectId, path);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, path, draftKey, forgetFile]);

  // Saving a truncated or non-UTF-8 file would overwrite it with a damaged copy.
  const readOnlyReason = !file
    ? null
    : file.truncated
      ? "Read-only: only the first 1 MB is loaded."
      : file.content.includes("�")
        ? "Read-only: not valid UTF-8."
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

  const copyPath = async () => {
    if (!path) return;
    try {
      await copyText(`${project.path}/${path}`);
      useToasts.getState().show("Path copied");
    } catch (e) {
      reportError(e);
    }
  };

  const treeToggle = !treeOpen && (
    <IconButton label="Show tree" size="sm" onClick={onToggleTree}>
      <PanelRightOpen size={14} />
    </IconButton>
  );

  if (!path) return <RecentFiles project={project} trailing={treeToggle} />;

  return (
    <div className="file-viewer">
      <div className="file-viewer-head">
        <Breadcrumb path={path} onOpenDir={onOpenDir} />
        {dirty && <span className="unsaved-dot" title="Unsaved changes" aria-label="Unsaved changes" />}
        <div className="flex-1" />
        {file && !dirty && <span className="text-3 file-size">{formatSize(file.size)}</span>}
        {dirty && (
          <>
            <IconButton label="Discard" size="sm" onClick={revert} disabled={saving}>
              <RotateCcw size={13} />
            </IconButton>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void save()} disabled={saving}>
              <Save size={12} />
              Save
              <kbd>⌘S</kbd>
            </button>
          </>
        )}
        <IconButton label="Copy path" size="sm" onClick={() => void copyPath()}>
          <Copy size={13} />
        </IconButton>
        <IconButton label="Show in Finder" size="sm" onClick={() => revealInFinder(projectId, path).catch(reportError)}>
          <FolderOpen size={13} />
        </IconButton>
        {treeToggle}
      </div>
      {readOnlyReason && <div className="diff-note">{readOnlyReason}</div>}
      {error ? (
        <div className="panel-empty">{error}</div>
      ) : !file ? (
        <div className="panel-empty">Loading…</div>
      ) : file.binary ? (
        <div className="panel-empty">Binary file</div>
      ) : (
        <ErrorBoundary key={path}>
          <CodeEditor
            path={path}
            value={content}
            readOnly={readOnlyReason !== null}
            jumpLine={jumpLine}
            onJumped={onJumped}
            onChange={change}
            onSave={() => void save()}
          />
        </ErrorBoundary>
      )}
    </div>
  );
}

/** `src › components › FilesView.tsx`; folder segments open that folder in the tree. */
function Breadcrumb({ path, onOpenDir }: { path: string; onOpenDir: (path: string) => void }) {
  const parts = path.split("/");
  const name = parts[parts.length - 1] ?? path;
  return (
    <nav className="breadcrumb" aria-label="File location" title={path}>
      {parts.slice(0, -1).map((part, i) => {
        const dir = parts.slice(0, i + 1).join("/");
        return (
          <span className="crumb-wrap" key={dir}>
            <button type="button" className="crumb" onClick={() => onOpenDir(dir)}>
              {part}
            </button>
            <ChevronRight size={12} className="crumb-sep" />
          </span>
        );
      })}
      <span className="crumb is-current">
        <FileText size={13} className="text-2" />
        {name}
      </span>
    </nav>
  );
}

function RecentFiles({ project, trailing }: { project: Project; trailing: React.ReactNode }) {
  const recent = useUi((s) => s.recentFiles[project.id] ?? NO_RECENTS);
  const selectFile = useUi((s) => s.selectFile);
  const forgetFile = useUi((s) => s.forgetFile);

  return (
    <div className="file-viewer">
      <div className="file-viewer-head">
        <span className="text-2">No file</span>
        <div className="flex-1" />
        {trailing}
      </div>
      <div className="recent">
        <div className="recent-title">
          <Clock size={13} />
          Recent
        </div>
        {recent.length === 0 ? (
          <div className="recent-empty">Open a file from the tree.</div>
        ) : (
          <HoverList className="recent-list">
            {recent.map((p) => {
              const dir = parentOf(p);
              return (
                <div key={p} className="recent-row hover-item" onClick={() => selectFile(project.id, p)} title={p}>
                  <FileText size={14} className="text-3" />
                  <span className="recent-name truncate">{p.split("/").pop()}</span>
                  {dir && <span className="recent-dir truncate">{dir}</span>}
                  <IconButton
                    label="Remove"
                    size="sm"
                    className="recent-remove"
                    onClick={(e) => {
                      e.stopPropagation();
                      forgetFile(project.id, p);
                    }}
                  >
                    <X size={12} />
                  </IconButton>
                </div>
              );
            })}
          </HoverList>
        )}
      </div>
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
          placeholder="Name"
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
