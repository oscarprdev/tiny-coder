import { Fragment, useState } from "react";
import { ChevronRight, Circle, CircleCheck, Copy, Ellipsis, File, FileText, FolderOpen, Undo2 } from "lucide-react";
import { revealInFinder } from "../../lib/commands";
import type { DiffHunk, FileDiff } from "../../lib/types";
import { useGit } from "../../store/git";
import { reportError, useToasts } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";

const LARGE_DIFF_LINES = 800;

const STATUS_LABEL: Record<FileDiff["status"], string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  untracked: "U",
};

function splitPath(path: string) {
  const parts = path.split("/");
  const name = parts.pop() ?? path;
  const dir = parts.length > 2 ? `…/${parts.slice(-2).join("/")}/` : parts.length ? `${parts.join("/")}/` : "";
  return { name, dir };
}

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
  onToggleViewed: () => void;
}

export function DiffFile({ projectId, file, viewed, onToggleViewed }: DiffFileProps) {
  const lineCount = file.hunks.reduce((n, h) => n + h.lines.length, 0);
  const [open, setOpen] = useState(lineCount <= LARGE_DIFF_LINES);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const discardFile = useGit((s) => s.discardFile);
  const openPanel = useUi((s) => s.openPanel);
  const selectFile = useUi((s) => s.selectFile);
  const menu = useMenuAnchor();
  const { name, dir } = splitPath(file.path);
  const expanded = open && !viewed;

  const closeMenu = () => {
    menu.close();
    setConfirmDiscard(false);
  };

  return (
    <div className={`diff-file${viewed ? " is-viewed" : ""}`}>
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
        <span className="stat">
          {file.additions > 0 && <span className="add">+{file.additions}</span>}
          {file.deletions > 0 && <span className="del">−{file.deletions}</span>}
        </span>
        <IconButton
          label={viewed ? "Mark as not viewed" : "Mark as viewed"}
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            onToggleViewed();
          }}
        >
          {viewed ? <CircleCheck size={14} className="add" /> : <Circle size={14} />}
        </IconButton>
        <IconButton label="File actions" size="sm" onClick={(e) => menu.openAt(e)}>
          <Ellipsis size={14} />
        </IconButton>
      </div>

      {expanded && (
        <div className="diff-body">
          {file.binary ? (
            <div className="diff-note">Binary file not shown</div>
          ) : file.hunks.length === 0 ? (
            <div className="diff-note">{file.status === "renamed" ? "Renamed without changes" : "No text changes"}</div>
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
                        <tr key={j} className={`diff-line ${line.kind}`}>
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
          {file.truncated && <div className="diff-note">Diff truncated. Open the file to see all of it.</div>}
        </div>
      )}
      {!open && lineCount > LARGE_DIFF_LINES && !viewed && (
        <button type="button" className="diff-note diff-note-btn" onClick={() => setOpen(true)}>
          Large diff ({lineCount} lines). Click to show.
        </button>
      )}

      {menu.anchor && (
        <Menu anchor={menu.anchor} align="end" onClose={closeMenu}>
          <MenuItem
            icon={<File size={14} />}
            label="Open in Files"
            disabled={file.status === "deleted"}
            onSelect={() => {
              closeMenu();
              selectFile(projectId, file.path);
              openPanel("files");
            }}
          />
          <MenuItem
            icon={<FolderOpen size={14} />}
            label="Reveal in Finder"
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
                .then(() => useToasts.getState().show("Path copied"))
                .catch(reportError);
            }}
          />
          <MenuSeparator />
          <MenuItem
            icon={<Undo2 size={14} />}
            label={confirmDiscard ? "Click again to discard" : file.status === "untracked" ? "Delete file" : "Discard changes"}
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
}
