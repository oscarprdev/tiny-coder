import { Fragment, memo, useEffect, useRef, useState } from "react";
import { ChevronRight, Circle, CircleCheck, Copy, Ellipsis, File, FileText, FolderOpen, Undo2 } from "lucide-react";
import { revealInFinder } from "../../lib/commands";
import { splitPath } from "../../lib/path";
import { diffSelection } from "../../lib/selection";
import type { DiffHunk, FileDiff } from "../../lib/types";
import { useGit } from "../../store/git";
import { reportError, useToasts } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { onSelectionEnd, useSelectionTooltip } from "../chat/SelectionTooltip";
import { IconButton } from "../ui/IconButton";
import { RollingNumber } from "../ui/RollingNumber";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { DiffSelectionLayer, type SelectionFx } from "../ui/SelectionLayer";

const LARGE_DIFF_LINES = 800;

/** Row heights of `.diff-table` in app.css. */
const LINE_HEIGHT = 20;
const GAP_HEIGHT = 24;

const STATUS_LABEL: Record<FileDiff["status"], string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  untracked: "U",
};

/** Lines between the previous hunk and this one that the diff does not show. */
function gapBefore(hunks: DiffHunk[], index: number): number {
  const hunk = hunks[index]!;
  if (hunk.newStart === 0) return 0;
  const prev = hunks[index - 1];
  const prevEnd = prev ? prev.newStart + prev.newLines - 1 : 0;
  return Math.max(0, hunk.newStart - prevEnd - 1);
}

interface DiffFileProps {
  projectId: string;
  file: FileDiff;
  viewed: boolean;
  onViewed: (file: FileDiff, viewed: boolean) => void;
}

/** One file's diff. The store keeps unchanged files as they were, so only the ones that changed render again. */
export const DiffFile = memo(function DiffFile({ projectId, file, viewed, onViewed }: DiffFileProps) {
  const lineCount = file.hunks.reduce((n, h) => n + h.lines.length, 0);
  const [open, setOpen] = useState(lineCount <= LARGE_DIFF_LINES);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const discardFile = useGit((s) => s.discardFile);
  const scope = useUi((s) => s.changesScope);
  const openPanel = useUi((s) => s.openPanel);
  const selectFile = useUi((s) => s.selectFile);
  const menu = useMenuAnchor();
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const tip = useSelectionTooltip();
  const selectionFx = useRef<SelectionFx>(null);
  // Non-zero while the chat asked for this file: open it, scroll to it, then drop the request.
  const focus = useUi((s) => (s.diffFocus?.projectId === projectId && s.diffFocus.path === file.path ? s.diffFocus.seq : 0));
  useEffect(() => {
    if (!focus) return;
    setOpen(true);
    onViewed(file, false);
    // Scroll only the list: scrollIntoView could also shift the panel while it slides open.
    const el = rootRef.current;
    const list = el?.closest<HTMLElement>(".changes-scroll");
    if (el && list) {
      const offset = el.getBoundingClientRect().top - list.getBoundingClientRect().top;
      list.scrollTo({ top: list.scrollTop + offset, behavior: "smooth" });
    }
    useUi.setState({ diffFocus: null });
  }, [focus]);
  const { name, dir } = splitPath(file.path);
  const expanded = open && !viewed;
  // Rows far from view are not laid out; their exact height keeps the scrollbar honest.
  const bodyHeight = lineCount * LINE_HEIGHT + file.hunks.filter((_, i) => gapBefore(file.hunks, i) > 0).length * GAP_HEIGHT;

  const closeMenu = () => {
    menu.close();
    setConfirmDiscard(false);
  };

  return (
    <div ref={rootRef} className={`diff-file${viewed ? " is-viewed" : ""}`}>
      <div className="diff-file-header" onClick={() => setOpen((o) => !o)}>
        <ChevronRight size={14} className={`chevron${expanded ? " is-open" : ""}`} />
        <FileText size={14} className="text-2" />
        <span className={`diff-status status-${file.status}`} title={file.status}>
          {STATUS_LABEL[file.status]}
        </span>
        <span className="diff-file-name" title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
          {name}
        </span>
        <span className="diff-file-dir truncate">{dir}</span>
        <div className="flex-1" />
        <span className="stat" key={`${projectId}:${scope}`}>
          {file.additions > 0 && (
            <span className="add">
              +<RollingNumber value={file.additions} />
            </span>
          )}
          {file.deletions > 0 && (
            <span className="del">
              −<RollingNumber value={file.deletions} />
            </span>
          )}
        </span>
        <IconButton
          label={viewed ? "Unmark viewed" : "Mark viewed"}
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            onViewed(file, !viewed);
          }}
        >
          {viewed ? <CircleCheck size={14} className="add" /> : <Circle size={14} />}
        </IconButton>
        <IconButton label="More" size="sm" onClick={(e) => menu.openAt(e)}>
          <Ellipsis size={14} />
        </IconButton>
      </div>

      {expanded && (
        <div
          ref={bodyRef}
          className="diff-body"
          style={{ containIntrinsicSize: `auto ${bodyHeight}px` }}
          onMouseDown={(e) =>
            onSelectionEnd(e, (x, y) => {
              const lines = bodyRef.current && diffSelection(file, bodyRef.current);
              if (lines) {
                tip.show(x, y, { path: file.path, ...lines });
                selectionFx.current?.sweep();
              } else tip.hide();
            })
          }
        >
          <DiffSelectionLayer ref={selectionFx} version={file} />
          {file.binary ? (
            <div className="diff-note">Binary file</div>
          ) : file.hunks.length === 0 ? (
            <div className="diff-note">{file.status === "renamed" ? "Renamed only" : "No text changes"}</div>
          ) : (
            <table className="diff-table">
              <tbody>
                {file.hunks.map((hunk, i) => {
                  const gap = gapBefore(file.hunks, i);
                  return (
                    <Fragment key={i}>
                      {gap > 0 && (
                        <tr className="diff-gap">
                          <td className="ln">{gap}</td>
                          <td className="code">unchanged {gap === 1 ? "line" : "lines"}</td>
                        </tr>
                      )}
                      {hunk.lines.map((line, j) => (
                        <tr key={j} className={`diff-line ${line.kind}`} data-hunk={i} data-line={j}>
                          <td className="ln">{line.kind === "remove" ? line.oldLine : line.newLine}</td>
                          <td className="code">{line.text || " "}</td>
                        </tr>
                      ))}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
          {file.truncated && <div className="diff-note">Diff truncated.</div>}
        </div>
      )}
      {!open && lineCount > LARGE_DIFF_LINES && !viewed && (
        <button type="button" className="diff-note diff-note-btn" onClick={() => setOpen(true)}>
          Show {lineCount} lines
        </button>
      )}

      {tip.element}
      {menu.anchor && (
        <Menu anchor={menu.anchor} align="end" onClose={closeMenu}>
          <MenuItem
            icon={<File size={14} />}
            label="Open"
            disabled={file.status === "deleted"}
            onSelect={() => {
              closeMenu();
              selectFile(projectId, file.path);
              openPanel("files");
            }}
          />
          <MenuItem
            icon={<FolderOpen size={14} />}
            label="Show in Finder"
            disabled={file.status === "deleted"}
            onSelect={() => {
              closeMenu();
              revealInFinder(projectId, file.path).catch(reportError);
            }}
          />
          <MenuItem
            icon={<Copy size={14} />}
            label="Copy path"
            onSelect={() => {
              closeMenu();
              navigator.clipboard
                .writeText(file.path)
                .then(() => useToasts.getState().show("Path copied", file.path))
                .catch(reportError);
            }}
          />
          <MenuSeparator />
          <MenuItem
            icon={<Undo2 size={14} />}
            label={confirmDiscard ? "Confirm discard" : file.status === "untracked" ? "Delete" : "Discard"}
            danger
            onSelect={() => {
              if (!confirmDiscard) return setConfirmDiscard(true);
              closeMenu();
              void discardFile(projectId, file.path);
            }}
          />
        </Menu>
      )}
    </div>
  );
});
