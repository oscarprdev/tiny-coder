import { useCallback, useEffect, useRef, useState } from "react";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";
import typescript from "highlight.js/lib/languages/typescript";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import { ChevronRight, Copy, Edit2, FileText, Folder, FolderOpen, RefreshCw, Save, X } from "lucide-react";
import { createFile, createFolder, deletePath, listDir, readFile, renamePath, revealInFinder, writeFile } from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import type { DirEntry, FileContent, Project } from "../../lib/types";
import { reportError, useToasts } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import "highlight.js/styles/atom-one-dark.css";

hljs.registerLanguage("bash", bash);
hljs.registerLanguage("json", json);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("python", python);
hljs.registerLanguage("rust", rust);

function ancestors(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

function guessLanguage(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    js: "javascript",
    ts: "typescript",
    tsx: "typescript",
    jsx: "javascript",
    json: "json",
    yml: "yaml",
    yaml: "yaml",
    py: "python",
    rs: "rust",
    sh: "bash",
    bash: "bash",
    zsh: "bash",
    md: "markdown",
    css: "css",
    html: "html",
    xml: "xml",
  };
  return map[ext] ?? "plaintext";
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
      void loadDir(parent);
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
      selectFile(project.id, newPath);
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
      if (selected === path) selectFile(project.id, null);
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
          <IconButton label="Reload files" size="sm" onClick={reload}>
            <RefreshCw size={13} />
          </IconButton>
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
      <FileViewer projectId={project.id} path={selected} onFileChanged={() => void reload()} />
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
          {entry.isDir && (
            <>
              <MenuItem
                icon={<FileText size={14} />}
                label="New file"
                onSelect={() => {
                  closeMenu();
                  onCreateDialog({ parent: entry.path, type: "file", name: "" });
                }}
              />
              <MenuItem
                icon={<Folder size={14} />}
                label="New folder"
                onSelect={() => {
                  closeMenu();
                  onCreateDialog({ parent: entry.path, type: "folder", name: "" });
                }}
              />
              <MenuSeparator />
            </>
          )}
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

interface FileViewerProps {
  projectId: string;
  path: string | null;
  onFileChanged: () => void;
}

function FileViewer({ projectId, path, onFileChanged }: FileViewerProps) {
  const [file, setFile] = useState<FileContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setFile(null);
    setError(null);
    setEditing(false);
    if (!path) return;
    let cancelled = false;
    readFile(projectId, path)
      .then((f) => {
        if (!cancelled) {
          setFile(f);
          setContent(f.content);
        }
      })
      .catch((e) => !cancelled && setError(toAppError(e).message));
    return () => {
      cancelled = true;
    };
  }, [projectId, path]);

  const save = async () => {
    if (!path) return;
    setSaving(true);
    try {
      await writeFile(projectId, path, content);
      setEditing(false);
      setFile((f) => (f ? { ...f, content } : null));
      useToasts.getState().show("Saved");
      onFileChanged();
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
        <div className="flex-1" />
        {file && <span className="text-3">{formatSize(file.size)}</span>}
        {!file?.binary && editing && (
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={saving}>
            <Save size={13} />
            Save
          </button>
        )}
        {!file?.binary && !editing && (
          <IconButton label="Edit" size="sm" onClick={() => setEditing(true)}>
            <Edit2 size={13} />
          </IconButton>
        )}
        {editing && (
          <IconButton label="Cancel" size="sm" onClick={() => setEditing(false)}>
            <X size={13} />
          </IconButton>
        )}
        <IconButton label="Reveal in Finder" size="sm" onClick={() => revealInFinder(projectId, path).catch(reportError)}>
          <Copy size={13} />
        </IconButton>
      </div>
      {error ? (
        <div className="panel-empty">{error}</div>
      ) : !file ? (
        <div className="panel-empty">Loading…</div>
      ) : file.binary ? (
        <div className="panel-empty">Binary file not shown</div>
      ) : editing ? (
        <textarea className="file-editor" value={content} onChange={(e) => setContent(e.target.value)} />
      ) : (
        <div className="code-scroll">
          <pre
            className="code-highlighted"
            dangerouslySetInnerHTML={{
              __html: hljs.highlight(file.content, { language: guessLanguage(path), ignoreIllegals: true }).value,
            }}
          />
        </div>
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
