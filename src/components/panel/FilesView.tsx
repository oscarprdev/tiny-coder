import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, FileText, Folder, FolderOpen, RefreshCw } from "lucide-react";
import { listDir, readFile, revealInFinder } from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import type { DirEntry, FileContent, Project } from "../../lib/types";
import { reportError } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { IconButton } from "../ui/IconButton";

function ancestors(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

export function FilesView({ project }: { project: Project }) {
  const selected = useUi((s) => s.selectedFile[project.id] ?? null);
  const selectFile = useUi((s) => s.selectFile);
  const [dirs, setDirs] = useState<Record<string, DirEntry[]>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});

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
    // Loading an already-loaded folder again is harmless, so `dirs` is not a dependency.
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
            path=""
            depth={0}
            dirs={dirs}
            open={open}
            selected={selected}
            onToggle={toggleDir}
            onSelect={(p) => selectFile(project.id, p)}
          />
        </div>
      </div>
      <FileViewer projectId={project.id} path={selected} />
    </div>
  );
}

interface TreeLevelProps {
  path: string;
  depth: number;
  dirs: Record<string, DirEntry[]>;
  open: Record<string, boolean>;
  selected: string | null;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
}

function TreeLevel({ path, depth, dirs, open, selected, onToggle, onSelect }: TreeLevelProps) {
  const entries = dirs[path];
  if (!entries) return <div className="tree-loading" style={{ paddingLeft: 12 + depth * 14 }}>…</div>;
  return (
    <>
      {entries.map((entry) => (
        <div key={entry.path}>
          <button
            type="button"
            className={`tree-row${selected === entry.path ? " is-selected" : ""}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            onClick={() => (entry.isDir ? onToggle(entry.path) : onSelect(entry.path))}
            title={entry.path}
          >
            {entry.isDir ? (
              <>
                <ChevronRight size={12} className={`chevron${open[entry.path] ? " is-open" : ""}`} />
                {open[entry.path] ? <FolderOpen size={14} className="text-2" /> : <Folder size={14} className="text-2" />}
              </>
            ) : (
              <>
                <span className="chevron-space" />
                <FileText size={14} className="text-3" />
              </>
            )}
            <span className="truncate">{entry.name}</span>
          </button>
          {entry.isDir && open[entry.path] && (
            <TreeLevel {...{ dirs, open, selected, onToggle, onSelect }} path={entry.path} depth={depth + 1} />
          )}
        </div>
      ))}
    </>
  );
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function FileViewer({ projectId, path }: { projectId: string; path: string | null }) {
  const [file, setFile] = useState<FileContent | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setFile(null);
    setError(null);
    if (!path) return;
    let cancelled = false;
    readFile(projectId, path)
      .then((f) => !cancelled && setFile(f))
      .catch((e) => !cancelled && setError(toAppError(e).message));
    return () => {
      cancelled = true;
    };
  }, [projectId, path]);

  const gutter = useMemo(() => {
    if (!file || file.binary) return "";
    const count = file.content.split("\n").length;
    return Array.from({ length: count }, (_, i) => i + 1).join("\n");
  }, [file]);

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
        <IconButton
          label="Reveal in Finder"
          size="sm"
          onClick={() => revealInFinder(projectId, path).catch(reportError)}
        >
          <FolderOpen size={13} />
        </IconButton>
      </div>
      {error ? (
        <div className="panel-empty">{error}</div>
      ) : !file ? (
        <div className="panel-empty">Loading…</div>
      ) : file.binary ? (
        <div className="panel-empty">Binary file not shown</div>
      ) : (
        <div className="code-scroll">
          {file.truncated && <div className="diff-note">Only the first 1 MB is shown.</div>}
          <div className="code-grid">
            <pre className="code-gutter" aria-hidden>
              {gutter}
            </pre>
            <pre className="code-text">{file.content}</pre>
          </div>
        </div>
      )}
    </div>
  );
}
