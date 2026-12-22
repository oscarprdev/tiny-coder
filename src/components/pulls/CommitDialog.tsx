import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileDiff as FileDiffIcon,
  FileMinus,
  FilePlus,
  Folder,
  FolderOpen,
  GitCommitHorizontal,
  ListTree,
  X,
} from "lucide-react";
import { gitCommitDiff, openLink } from "../../lib/commands";
import { buildTree, treeRows } from "../../lib/fileTree";
import { toAppError } from "../../lib/ipc";
import { timeAgo } from "../../lib/links";
import type { FileDiff, PullCommit } from "../../lib/types";
import { useEscape } from "../../lib/useEscape";
import { useLeave } from "../../lib/useLeave";
import { reportError } from "../../store/toasts";
import { CopyButton } from "../chat/CopyButton";
import { plural } from "../git/GitActionDialog";
import { Avatar } from "../ui/Avatar";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, useMenuAnchor } from "../ui/Menu";
import { Loading, Skeleton, SkeletonText } from "../ui/Skeleton";
import { CommitFile, linesOf } from "./CommitFile";
import { DiffStat } from "./DiffStat";

/** Files longer than this, and those after so many lines in all, wait to be opened. */
const LONG_FILE_LINES = 600;
const OPEN_LINES = 4000;
/** It closes when its fade ends, or after this if that never comes. */
const CLOSE_MAX_MS = 500;

export const shortSha = (sha: string) => sha.slice(0, 7);

/** A commit never changes, so it is read once. `files` is null until it is. */
function useCommitDiff(rootId: string, number: number, sha: string) {
  const [read, setRead] = useState<{ sha: string; files: FileDiff[] | null; error: string | null } | null>(null);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let current = true;
    setRead(null);
    gitCommitDiff(rootId, number, sha).then(
      // In the order of the tree beside them.
      (files) => current && setRead({ sha, files: treeRows(buildTree(files)).flatMap((row) => (row.kind === "file" ? [row.file] : [])), error: null }),
      (e) => current && setRead({ sha, files: null, error: toAppError(e).message }),
    );
    return () => {
      current = false;
    };
  }, [rootId, number, sha, tries]);

  // Until the effect runs, what was read is still the commit before.
  const own = read?.sha === sha ? read : null;
  return { files: own?.files ?? null, error: own?.error ?? null, retry: () => setTries((n) => n + 1) };
}

interface CommitDialogProps {
  rootId: string;
  /** The pull request's number. */
  number: number;
  /** The pull request's commits, to go from one to another. */
  commits: PullCommit[];
  commit: PullCommit;
  onPick: (sha: string) => void;
  onClose: () => void;
}

/** What one commit changed, over the pull request's dialog, whose corner stays in sight. */
export function CommitDialog({ rootId, number, commits, commit, onPick, onClose }: CommitDialogProps) {
  const { sha, title, author, avatar, committedAt, url } = commit;
  const { files, error, retry } = useCommitDiff(rootId, number, sha);
  const [treeOpen, setTreeOpen] = useState(true);
  const [closing, setClosing] = useState(false);
  const overlay = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const menu = useMenuAnchor();

  // Thousands of lines are slow to put back on the page, as `useLeave` does, so this one fades
  // while still mounted. The hook is for when the pull request's dialog goes and takes it along.
  useLeave(overlay);
  const close = () => setClosing(true);
  useEscape(close, !closing);
  const closed = useRef(onClose);
  useEffect(() => {
    closed.current = onClose;
  });
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => closed.current(), CLOSE_MAX_MS);
    return () => window.clearTimeout(timer);
  }, [closing]);
  useEffect(() => {
    const before = document.activeElement;
    dialog.current?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);

  const count = (key: "additions" | "deletions") => (files ?? []).reduce((n, file) => n + file[key], 0);

  return createPortal(
    <div
      ref={overlay}
      className={`dialog-overlay commit-overlay${closing ? " is-closing" : ""}`}
      onAnimationEnd={(e) => {
        if (closing && e.target === e.currentTarget) onClose();
      }}
      onMouseDown={(e) => {
        // The pull request's dialog is its parent in React, and must stay open.
        e.stopPropagation();
        if (e.target === e.currentTarget) close();
      }}
    >
      <div ref={dialog} className="dialog commit-dialog" role="dialog" aria-modal="true" aria-label={`Commit ${shortSha(sha)}`} tabIndex={-1}>
        <header className="pull-head">
          <div className="pull-title">
            <h3 className="truncate" title={title}>
              {title}
            </h3>
            <div className="flex-1" />
            <IconButton label="Open on GitHub" onClick={() => void openLink(url).catch(reportError)}>
              <ExternalLink size={14} />
            </IconButton>
            <IconButton label="Close" shortcut="Esc" onClick={close}>
              <X size={15} />
            </IconButton>
          </div>
          <div className="pull-meta">
            <IconButton label={treeOpen ? "Hide files" : "Show files"} size="sm" active={treeOpen} onClick={() => setTreeOpen((on) => !on)}>
              <ListTree size={14} />
            </IconButton>
            <button type="button" className="commit-picker" aria-haspopup="menu" title="Go to another commit" onClick={(e) => menu.openAt(e)}>
              <GitCommitHorizontal size={14} />
              Commit <code>{shortSha(sha)}</code>
              <ChevronDown size={13} />
            </button>
            <CopyButton text={sha} label="Copy commit SHA" />
            <span className="pull-opened text-2">
              <Avatar name={author} url={avatar} />
              <span className="truncate">
                <b>{author}</b> committed{" "}
                <time dateTime={committedAt} title={new Date(committedAt).toLocaleString()}>
                  {timeAgo(committedAt)}
                </time>
              </span>
            </span>
            {files ? (
              <span className="pull-size">
                <span className="text-2">{plural(files.length, "file")}</span>
                <DiffStat additions={count("additions")} deletions={count("deletions")} />
              </span>
            ) : (
              !error && <Skeleton width={110} />
            )}
          </div>
        </header>

        {error ? (
          <div className="commit-body">
            <div className="commit-files fade-list">
              <div className="pull-note">
                <span className="field-error" role="alert">
                  {error}
                </span>
                <button type="button" className="btn btn-sm" onClick={retry}>
                  Retry
                </button>
              </div>
            </div>
          </div>
        ) : files ? (
          // A new commit starts at its top, with its own folds.
          <Changes key={sha} files={files} treeOpen={treeOpen} />
        ) : (
          <ChangesSkeleton treeOpen={treeOpen} />
        )}
      </div>

      {menu.anchor && (
        <Menu anchor={menu.anchor} width={340} onClose={menu.close}>
          <HoverList className="menu-scroll">
            {commits.map((other) => (
              <MenuItem
                key={other.sha}
                label={other.title}
                hint={<code>{shortSha(other.sha)}</code>}
                checked={other.sha === sha}
                onSelect={() => {
                  menu.close();
                  onPick(other.sha);
                }}
              />
            ))}
          </HoverList>
        </Menu>
      )}
    </div>,
    document.body,
  );
}

/** The files that start open: what is short, until there is a lot to draw. */
function startOpen(files: FileDiff[]): Set<string> {
  let total = 0;
  const open = new Set<string>();
  for (const file of files) {
    const lines = linesOf(file);
    if (lines > LONG_FILE_LINES || total + lines > OPEN_LINES) continue;
    total += lines;
    open.add(file.path);
  }
  return open;
}

function Changes({ files, treeOpen }: { files: FileDiff[]; treeOpen: boolean }) {
  const list = useRef<HTMLDivElement>(null);
  const short = useMemo(() => startOpen(files), [files]);
  /** The files the user opened or closed. */
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  /** The file picked in the tree; a new object each time, so the same one can be picked again. */
  const [picked, setPicked] = useState<{ path: string } | null>(null);
  const onToggle = useCallback((path: string, open: boolean) => setFolds((all) => ({ ...all, [path]: open })), []);

  const onPick = useCallback(
    (path: string) => {
      onToggle(path, true);
      setPicked({ path });
    },
    [onToggle],
  );
  // After it is drawn open, so there is room to bring it to the top.
  useLayoutEffect(() => {
    if (picked) list.current?.querySelector(`[data-path="${CSS.escape(picked.path)}"]`)?.scrollIntoView({ block: "start" });
  }, [picked]);

  return (
    <div className="commit-body">
      <div className={`commit-side-slot${treeOpen ? "" : " is-closed"}`} inert={!treeOpen}>
        <FileTree files={files} picked={picked?.path ?? null} onPick={onPick} />
      </div>
      <div ref={list} className="commit-files fade-list">
        {files.length === 0 && <span className="text-3">This commit changes no files</span>}
        {files.map((file) => (
          <CommitFile
            key={file.path}
            file={file}
            open={folds[file.path] ?? short.has(file.path)}
            tooLong={folds[file.path] === undefined && !short.has(file.path)}
            onToggle={onToggle}
          />
        ))}
      </div>
    </div>
  );
}

function StatusIcon({ status }: { status: FileDiff["status"] }) {
  if (status === "added") return <FilePlus size={14} className="add" aria-label="Added" />;
  if (status === "deleted") return <FileMinus size={14} className="del" aria-label="Deleted" />;
  return <FileDiffIcon size={14} className="text-2" aria-label={status === "renamed" ? "Renamed" : "Modified"} />;
}

interface FileTreeProps {
  files: FileDiff[];
  picked: string | null;
  onPick: (path: string) => void;
}

/** The changed files in their folders; picking one brings its changes into view. */
function FileTree({ files, picked, onPick }: FileTreeProps) {
  const [filter, setFilter] = useState("");
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const query = filter.trim().toLowerCase();
  const tree = useMemo(() => buildTree(files.filter((file) => file.path.toLowerCase().includes(query))), [files, query]);
  // While filtering, every match shows.
  const rows = treeRows(tree, query ? {} : closed);

  return (
    <aside className="commit-side" aria-label="Changed files">
      <input
        type="text"
        value={filter}
        placeholder="Filter files"
        aria-label="Filter files"
        spellCheck={false}
        onChange={(e) => setFilter(e.target.value)}
      />
      <HoverList className="commit-tree">
        {rows.map((row) => {
          const isOpen = query !== "" || !closed[row.path];
          return (
            <button
              key={`${row.kind}:${row.path}`}
              type="button"
              className={`tree-row hover-item${row.path === picked ? " is-selected" : ""}`}
              style={{ paddingLeft: 6 + row.depth * 12 }}
              title={row.path}
              aria-expanded={row.kind === "folder" ? isOpen : undefined}
              onClick={() => (row.kind === "folder" ? setClosed((all) => ({ ...all, [row.path]: isOpen })) : onPick(row.path))}
            >
              {row.kind === "folder" ? (
                <>
                  <ChevronRight size={12} className={`chevron${isOpen ? " is-open" : ""}`} />
                  {isOpen ? <FolderOpen size={14} className="text-2" /> : <Folder size={14} className="text-2" />}
                </>
              ) : (
                <>
                  <span className="chevron-space" />
                  <StatusIcon status={row.file.status} />
                </>
              )}
              <span className="truncate">{row.name}</span>
            </button>
          );
        })}
        {rows.length === 0 && <span className="menu-empty">{query ? "No match" : "No files"}</span>}
      </HoverList>
    </aside>
  );
}

/** A few files of a tree and two diffs, in the boxes the real ones come in. */
function ChangesSkeleton({ treeOpen }: { treeOpen: boolean }) {
  return (
    <Loading label="Loading changes" className="commit-body">
      <div className={`commit-side-slot${treeOpen ? "" : " is-closed"}`}>
        <div className="commit-side">
          <Skeleton width="100%" height={28} />
          <div className="commit-tree">
            {[
              { depth: 0, width: 64 },
              { depth: 1, width: 92 },
              { depth: 2, width: 78 },
              { depth: 2, width: 104 },
              { depth: 1, width: 70 },
              { depth: 0, width: 88 },
            ].map(({ depth, width }) => (
              <div key={width} className="tree-row" style={{ paddingLeft: 23 + depth * 12 }}>
                <Skeleton width={14} height={14} />
                <Skeleton width={width} />
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="commit-files fade-list">
        {[
          { name: 210, lines: ["34%", "58%", "47%", "66%", "28%", "52%"] },
          { name: 160, lines: ["44%", "61%", "37%", "55%"] },
        ].map(({ name, lines }) => (
          <div key={name} className="pull-card commit-file">
            <div className="pull-card-head">
              <Skeleton width={name} />
              <div className="flex-1" />
              <Skeleton width={90} />
            </div>
            <div className="commit-lines-skeleton">
              <SkeletonText widths={lines} />
            </div>
          </div>
        ))}
      </div>
    </Loading>
  );
}
