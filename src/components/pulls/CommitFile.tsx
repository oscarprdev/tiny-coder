import { Fragment, memo, useMemo } from "react";
import { ChevronRight } from "lucide-react";
import { hunkRows } from "../../lib/hunkRows";
import type { DiffHunk, FileDiff } from "../../lib/types";
import { CopyButton } from "../chat/CopyButton";
import { plural } from "../git/GitActionDialog";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { DiffStat } from "./DiffStat";

export const linesOf = (file: FileDiff) => file.hunks.reduce((n, hunk) => n + hunk.lines.length, 0);

interface CommitFileProps {
  file: FileDiff;
  open: boolean;
  /** It is closed because it is long, not because the user closed it. */
  tooLong: boolean;
  onToggle: (path: string, open: boolean) => void;
}

/** What a commit did to one file: removed lines, with the ones that replaced them below. */
export const CommitFile = memo(function CommitFile({ file, open, tooLong, onToggle }: CommitFileProps) {
  const { path, oldPath, additions, deletions } = file;
  return (
    <section className="pull-card commit-file" data-path={path} aria-label={path}>
      <header className="pull-card-head">
        <button type="button" className="pull-file" aria-expanded={open} title={path} onClick={() => onToggle(path, !open)}>
          <ChevronRight size={14} className={`chevron${open ? " is-open" : ""}`} />
          <FileTypeIcon name={path} size={14} />
          <span className="pull-file-name truncate">{oldPath ? `${oldPath} → ${path}` : path}</span>
        </button>
        <CopyButton text={path} label="Copy path" />
        <DiffStat additions={additions} deletions={deletions} />
      </header>
      {open && <FileBody file={file} />}
      {!open && tooLong && (
        <button type="button" className="diff-note diff-note-btn" onClick={() => onToggle(path, true)}>
          Show {plural(linesOf(file), "line")}
        </button>
      )}
    </section>
  );
});

function FileBody({ file }: { file: FileDiff }) {
  if (file.binary) return <div className="diff-note">Binary file</div>;
  if (file.hunks.length === 0) {
    return <div className="diff-note">{file.status === "renamed" ? "Renamed without changes" : "No text changes"}</div>;
  }
  return (
    <>
      <Lines file={file} />
      {file.truncated && <div className="diff-note">The rest is too long to show</div>}
    </>
  );
}

function hunkTitle({ oldStart, oldLines, newStart, newLines, section }: DiffHunk): string {
  return `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@ ${section}`.trim();
}

function Lines({ file }: { file: FileDiff }) {
  const hunks = useMemo(() => file.hunks.map((hunk) => hunkRows(hunk, file)), [file]);
  return (
    <table className="commit-lines">
      <colgroup>
        <col className="commit-ln" />
        <col className="commit-ln" />
        <col />
      </colgroup>
      <tbody>
        {hunks.map((rows, i) => (
          <Fragment key={i}>
            <tr className="commit-hunk">
              <td className="ln" colSpan={2} />
              <td className="code">{hunkTitle(file.hunks[i]!)}</td>
            </tr>
            {rows.map(({ kind, oldLine, newLine, spans }, j) => (
              <tr key={j} className={`is-${kind}`}>
                <td className="ln">{oldLine}</td>
                <td className="ln">{newLine}</td>
                <td className="code">
                  {spans.map(({ text, className, changed }, k) =>
                    className || changed ? (
                      <span key={k} className={`${className}${changed ? " is-changed" : ""}`}>
                        {text}
                      </span>
                    ) : (
                      text
                    ),
                  )}
                </td>
              </tr>
            ))}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}
