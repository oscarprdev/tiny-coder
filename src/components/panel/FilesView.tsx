import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Copy,
  Edit2,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  X,
} from "lucide-react";
import { copyText } from "../../lib/clipboard";
import { createFile, createFolder, deletePath, listDir, readFile, renamePath, revealInFinder, writeFile } from "../../lib/commands";
import { sameJson } from "../../lib/equal";
import { toAppError } from "../../lib/ipc";
import type { DirEntry, FileContent, Root } from "../../lib/types";
import { useLeave } from "../../lib/useLeave";
import { useScrollFade } from "../../lib/useScrollFade";
import { scheduleGitRefresh } from "../../store/git";
import { useShortcutLabel } from "../../store/shortcuts";
import { reportError, useToasts } from "../../store/toasts";
import { FILES_TREE_DEFAULT, FILES_VIEWER_MIN, useUi } from "../../store/ui";
import { placeLabel } from "../../store/workspace";
import { Button } from "../ui/Button";
import { ErrorBoundary } from "../ui/ErrorBoundary";
import { FileTypeIcon } from "../ui/FileTypeIcon";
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

/** The bottom padding of `.files-tree-scroll`: not content to scroll to. */
const TREE_PADDING = 4;
/** The bottom padding of `.no-file-scroll`, likewise. */
const NO_FILE_PADDING = 40;

// A stable fallback: a selector that returns a fresh `[]` re-renders forever.
const NO_RECENTS: string[] = [];

interface TreeState {
  dirs: Record<string, DirEntry[]>;
  open: Record<string, boolean>;
}

/** Each folder's tree as it was left. Coming back shows it at once and reads it again behind. */
const trees = new Map<string, TreeState>();

/** Mounted anew for each project or worktree (its key in `RightPanel`). */
export const FilesView = memo(function FilesView({ project }: { project: Root }) {
  const selected = useUi((s) => s.selectedFile[project.id] ?? null);
  const selectFile = useUi((s) => s.selectFile);
  const forgetFile = useUi((s) => s.forgetFile);
  const renameRecent = useUi((s) => s.renameFile);
  const treeOpen = useUi((s) => s.filesTreeOpen);
  const toggleTree = useUi((s) => s.toggleFilesTree);
  const [dirs, setDirs] = useState<TreeState["dirs"]>(() => trees.get(project.id)?.dirs ?? {});
  const [open, setOpen] = useState<TreeState["open"]>(() => trees.get(project.id)?.open ?? {});
  const [createDialog, setCreateDialog] = useState<{ parent: string; type: "file" | "folder"; name: string } | null>(null);
  const [renameDialog, setRenameDialog] = useState<{ path: string; name: string } | null>(null);
  const tree = useRef<HTMLDivElement>(null);
  const moreBelow = useScrollFade(tree, TREE_PADDING);

  const loadDir = useCallback(
    async (path: string) => {
      try {
        const entries = await listDir(project.id, path);
        setDirs((d) => (sameJson(d[path], entries) ? d : { ...d, [path]: entries }));
      } catch (e) {
        // An open folder that was removed outside the app just leaves the tree.
        if (path && toAppError(e).kind === "notFound") setOpen((o) => ({ ...o, [path]: false }));
        else reportError(e);
      }
    },
    [project.id],
  );

  useEffect(() => {
    trees.set(project.id, { dirs, open });
  }, [project.id, dirs, open]);

  const reload = () => {
    const openDirs = ["", ...Object.keys(open).filter((p) => open[p])];
    for (const p of openDirs) void loadDir(p);
  };

  // The remembered tree may be out of date by now.
  useEffect(reload, [loadDir]);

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
    // Known ones too: they show at once and may have changed while closed.
    if (next) void loadDir(path);
  };

  const newFile = () => setCreateDialog({ parent: "", type: "file", name: "" });

  /** Opens a folder and everything above it in the tree (breadcrumb clicks). */
  const openDir = (path: string) => {
    const chain = [...ancestors(path), path].filter(Boolean);
    setOpen((o) => ({ ...o, ...Object.fromEntries(chain.map((p) => [p, true])) }));
    for (const p of chain) void loadDir(p);
  };

  const doCreate = async (parent: string, type: "file" | "folder", name: string) => {
    const path = parent ? `${parent}/${name}` : name;
    try {
      if (type === "file") await createFile(project.id, path);
      else await createFolder(project.id, path);
      if (parent) setOpen((o) => ({ ...o, [parent]: true }));
      void loadDir(parent);
      if (type === "file") selectFile(project.id, path);
      useToasts.getState().show(`Created ${type}`, placeLabel(project.id, path));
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
      useToasts.getState().show("Renamed", placeLabel(project.id, `${oldPath} → ${newPath}`));
    } catch (e) {
      reportError(e);
    }
  };

  const doDelete = async (path: string) => {
    const parent = parentOf(path);
    try {
      await deletePath(project.id, path);
      openFiles.delete(`${project.id}:${path}`);
      forgetFile(project.id, path);
      if (selected === path || selected?.startsWith(`${path}/`)) selectFile(project.id, null);
      void loadDir(parent);
      useToasts.getState().show("Deleted", placeLabel(project.id, path));
    } catch (e) {
      reportError(e);
    }
  };

  // Rows get the same object for as long as the tree is mounted, so opening a folder or
  // picking a file only renders the rows it changes.
  const handlers: TreeActions = {
    toggle: toggleDir,
    select: (path) => selectFile(project.id, path),
    create: (parent, type) => setCreateDialog({ parent, type, name: "" }),
    rename: (path, name) => setRenameDialog({ path, name }),
    remove: (path) => void doDelete(path),
  };
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });
  const [actions] = useState<TreeActions>(() => ({
    toggle: (path) => latest.current.toggle(path),
    select: (path) => latest.current.select(path),
    create: (parent, type) => latest.current.create(parent, type),
    rename: (path, name) => latest.current.rename(path, name),
    remove: (path) => latest.current.remove(path),
  }));

  return (
    <div className="files">
      <FileViewer
        project={project}
        path={selected}
        treeOpen={treeOpen}
        onToggleTree={toggleTree}
        onOpenDir={openDir}
        onNewFile={newFile}
      />

      <TreePane open={treeOpen}>
        <div className="files-tree-head">
          <span className="truncate">Files</span>
          <div className="files-tree-actions">
            <IconButton label="New file" size="sm" onClick={newFile}>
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
        <HoverList ref={tree} className={`files-tree-scroll scroll-fade${moreBelow ? " has-more" : ""}`}>
          <TreeLevel path="" depth={0} dirs={dirs} open={open} selected={selected} actions={actions} />
        </HoverList>
      </TreePane>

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
});

/** The tree's side of the tab. Only it reads the width, so a drag renders neither the tree nor the editor. */
function TreePane({ open, children }: { open: boolean; children: React.ReactNode }) {
  const width = useUi((s) => s.filesTreeWidth);
  const style = { "--tree-w": `${width}px`, "--viewer-min": `${FILES_VIEWER_MIN}px` } as CSSProperties;

  return (
    <div className={`files-tree${open ? "" : " is-collapsed"}`} style={style} inert={!open}>
      <TreeResize />
      <div className="files-tree-inner">{children}</div>
    </div>
  );
}

/** `is-resizing-tree` keeps the sidebar's and the panel's grips from lighting up too. */
const RESIZING = ["is-resizing", "is-resizing-tree"];

/** The tree's left edge: drag to resize it, double-click to get the default width back. */
function TreeResize() {
  const setWidth = useUi((s) => s.setFilesTreeWidth);
  const dragging = useRef(false);

  const end = () => {
    if (!dragging.current) return;
    dragging.current = false;
    document.body.classList.remove(...RESIZING);
  };
  // A shortcut can leave the Files tab in the middle of a drag.
  useEffect(() => end, []);

  return (
    <div
      className="files-tree-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize file tree"
      onDoubleClick={() => setWidth(FILES_TREE_DEFAULT)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        document.body.classList.add(...RESIZING);
      }}
      onPointerMove={(e) => {
        if (!dragging.current) return;
        // The tree ends where the tab does, and takes no more than the file can give up.
        const files = e.currentTarget.closest(".files")?.getBoundingClientRect();
        if (files) setWidth(Math.min(files.right - e.clientX, files.width - FILES_VIEWER_MIN));
      }}
      onPointerUp={end}
      onPointerCancel={end}
    />
  );
}

/** What a row can ask the tree to do. */
interface TreeActions {
  toggle: (path: string) => void;
  select: (path: string) => void;
  create: (parent: string, type: "file" | "folder") => void;
  rename: (path: string, name: string) => void;
  remove: (path: string) => void;
}

interface TreeLevelProps extends TreeState {
  path: string;
  depth: number;
  selected: string | null;
  actions: TreeActions;
}

function TreeLevel({ path, depth, dirs, open, selected, actions }: TreeLevelProps) {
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
            actions={actions}
          />
          {entry.isDir && open[entry.path] && (
            <TreeLevel path={entry.path} depth={depth + 1} dirs={dirs} open={open} selected={selected} actions={actions} />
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
  actions: TreeActions;
}

const TreeRow = memo(function TreeRow({ entry, depth, isOpen, isSelected, actions }: TreeRowProps) {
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
        onClick={() => (entry.isDir ? actions.toggle(entry.path) : actions.select(entry.path))}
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
            <FileTypeIcon name={entry.name} size={14} />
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
              actions.create(createParent, "file");
            }}
          />
          <MenuItem
            icon={<FolderPlus size={14} />}
            label="New folder"
            onSelect={() => {
              closeMenu();
              actions.create(createParent, "folder");
            }}
          />
          <MenuSeparator />
          <MenuItem
            icon={<Edit2 size={14} />}
            label="Rename"
            onSelect={() => {
              closeMenu();
              actions.rename(entry.path, entry.name);
            }}
          />
          <MenuItem
            icon={<X size={14} />}
            label={confirmDelete ? "Confirm delete" : "Delete"}
            danger
            onSelect={() => {
              if (!confirmDelete) return setConfirmDelete(true);
              actions.remove(entry.path);
              closeMenu();
            }}
          />
        </Menu>
      )}
    </>
  );
});

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Unsaved edits survive switching files; keyed by project and path. */
const drafts = new Map<string, string>();

/** The last files read, by the same key: going back to one shows it at once, then reads it again. */
const openFiles = new Map<string, FileContent>();
const OPEN_FILES_MAX = 8;

function rememberFile(key: string, file: FileContent) {
  openFiles.delete(key);
  openFiles.set(key, file);
  // A Map keeps insertion order, so the first key is the one read longest ago.
  if (openFiles.size > OPEN_FILES_MAX) openFiles.delete(openFiles.keys().next().value!);
}

interface FileViewerProps {
  project: Root;
  path: string | null;
  treeOpen: boolean;
  onToggleTree: () => void;
  onOpenDir: (path: string) => void;
  onNewFile: () => void;
}

function FileViewer({ project, path, treeOpen, onToggleTree, onOpenDir, onNewFile }: FileViewerProps) {
  const projectId = project.id;
  const forgetFile = useUi((s) => s.forgetFile);
  const jumpLine = useUi((s) => s.fileLine[projectId] ?? null);
  const clearFileLine = useUi((s) => s.clearFileLine);
  const onJumped = useCallback(() => clearFileLine(projectId), [clearFileLine, projectId]);
  const [file, setFile] = useState<FileContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [content, setContent] = useState("");
  /** The file (its `draftKey`) that was read since it opened: until then the text may be an old one. */
  const [readKey, setReadKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const draftKey = path ? `${projectId}:${path}` : null;
  /** The file (its `draftKey`) that `file` and `content` belong to: for one render after a switch they do not. */
  const [shownKey, setShownKey] = useState<string | null>(null);
  const statusRef = useRef<HTMLSpanElement>(null);
  const canBack = useUi((s) => {
    const places = s.places[projectId];
    // Off the current place (its file is gone), Back leads to it.
    return places !== undefined && places.index >= 0 && (places.index > 0 || places.list[0]?.path !== s.selectedFile[projectId]);
  });
  const canForward = useUi((s) => {
    const places = s.places[projectId];
    return places !== undefined && places.index < places.list.length - 1;
  });
  const travel = useUi((s) => s.travel);
  const backKey = useShortcutLabel("goBack");
  const forwardKey = useShortcutLabel("goForward");

  // Before painting, so a known file shows at once, with its caret and scroll.
  useLayoutEffect(() => {
    setShownKey(draftKey);
    const known = draftKey ? openFiles.get(draftKey) : undefined;
    setFile(known ?? null);
    setError(null);
    setReadKey(null);
    setContent(known && draftKey ? (drafts.get(draftKey) ?? known.content) : "");
    if (!path || !draftKey) return;
    let cancelled = false;
    readFile(projectId, path)
      .then((f) => {
        if (cancelled) return;
        rememberFile(draftKey, f);
        setFile(f);
        setContent(drafts.get(draftKey) ?? f.content);
        setReadKey(draftKey);
      })
      .catch((e) => {
        if (cancelled) return;
        const err = toAppError(e);
        openFiles.delete(draftKey);
        setFile(null);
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
      const next = { ...file, content: text, size: new TextEncoder().encode(text).length };
      rememberFile(draftKey, next);
      setFile(next);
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
      useToasts.getState().show("Path copied", path);
    } catch (e) {
      reportError(e);
    }
  };

  const treeToggle = !treeOpen && (
    <IconButton label="Show tree" size="sm" onClick={onToggleTree}>
      <PanelRightOpen size={14} />
    </IconButton>
  );

  if (!path) return <NoFile project={project} trailing={treeToggle} onNewFile={onNewFile} />;

  return (
    <div className="file-viewer">
      <div className="file-viewer-head">
        <div className="file-nav">
          <IconButton label="Go back" shortcut={backKey} size="sm" disabled={!canBack} onClick={() => travel(projectId, -1)}>
            <ArrowLeft size={14} />
          </IconButton>
          <IconButton label="Go forward" shortcut={forwardKey} size="sm" disabled={!canForward} onClick={() => travel(projectId, 1)}>
            <ArrowRight size={14} />
          </IconButton>
        </div>
        <Breadcrumb path={path} onOpenDir={onOpenDir} />
        {dirty && <span className="unsaved-dot" title="Unsaved changes" aria-label="Unsaved changes" />}
        <div className="flex-1" />
        <span ref={statusRef} className="caret-status text-3" />
        {file && !dirty && <span className="text-3 file-size">{formatSize(file.size)}</span>}
        {dirty && (
          <>
            <IconButton label="Discard" size="sm" onClick={revert} disabled={saving}>
              <RotateCcw size={13} />
            </IconButton>
            <Button className="btn btn-sm btn-primary" busy={saving} icon={<Save size={12} />} onClick={() => void save()}>
              Save
              <kbd>⌘S</kbd>
            </Button>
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
      ) : !file || shownKey !== draftKey ? (
        <div className="panel-empty is-late">Loading…</div>
      ) : file.binary ? (
        <div className="panel-empty">Binary file</div>
      ) : (
        <ErrorBoundary key={path}>
          <CodeEditor
            rootId={projectId}
            path={path}
            value={content}
            readOnly={readOnlyReason !== null}
            jumpLine={readKey === draftKey ? jumpLine : null}
            restore={jumpLine === null}
            statusRef={statusRef}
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
        <FileTypeIcon name={name} size={13} />
        {name}
      </span>
    </nav>
  );
}

interface NoFileProps {
  project: Root;
  /** The Show tree button, while the tree is hidden. */
  trailing: React.ReactNode;
  onNewFile: () => void;
}

/** Nothing is open: what to do next, and the files open lately. */
function NoFile({ project, trailing, onNewFile }: NoFileProps) {
  const recent = useUi((s) => s.recentFiles[project.id] ?? NO_RECENTS);
  const selectFile = useUi((s) => s.selectFile);
  const forgetFile = useUi((s) => s.forgetFile);
  const setSearchOpen = useUi((s) => s.setSearchOpen);
  const searchKey = useShortcutLabel("search");
  const scroller = useRef<HTMLDivElement>(null);
  const moreBelow = useScrollFade(scroller, NO_FILE_PADDING);

  return (
    <div className="file-viewer no-file">
      {trailing && <div className="no-file-toggle">{trailing}</div>}
      <div ref={scroller} className={`no-file-scroll scroll-fade${moreBelow ? " has-more" : ""}`}>
        <HoverList className="no-file-column">
          <div className="list-section">
            <button type="button" className="no-file-row hover-item" onClick={() => setSearchOpen(true)}>
              <Search size={15} className="text-2" />
              <span className="truncate">Search files</span>
              <kbd>{searchKey}</kbd>
            </button>
            <button type="button" className="no-file-row hover-item" onClick={onNewFile}>
              <FilePlus size={15} className="text-2" />
              <span className="truncate">New file</span>
            </button>
          </div>
          {recent.length > 0 && (
            <section className="list-section" aria-label="Recent files">
              <div className="no-file-title">Recent</div>
              {recent.map((p) => {
                const name = p.split("/").pop() ?? p;
                return (
                  <div key={p} className="no-file-row is-recent hover-item">
                    <button type="button" className="no-file-open" title={p} onClick={() => selectFile(project.id, p)}>
                      <FileTypeIcon name={name} size={15} />
                      <span className="no-file-name truncate">{name}</span>
                      <span className="no-file-dir truncate">{parentOf(p)}</span>
                    </button>
                    <IconButton label="Remove" size="sm" className="no-file-remove" onClick={() => forgetFile(project.id, p)}>
                      <X size={12} />
                    </IconButton>
                  </div>
                );
              })}
            </section>
          )}
        </HoverList>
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
  const overlay = useRef<HTMLDivElement>(null);
  useLeave(overlay);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div ref={overlay} className="dialog-overlay" onClick={onClose}>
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
  const overlay = useRef<HTMLDivElement>(null);
  useLeave(overlay);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  return (
    <div ref={overlay} className="dialog-overlay" onClick={onClose}>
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
