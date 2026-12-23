import { MessageSquare, Sparkles, X } from "lucide-react";
import { splitPath } from "../../lib/path";
import type { CodeRef, CommentRef } from "../../lib/types";
import { FORGES } from "../../lib/forge";
import { useGit } from "../../store/git";
import { usePullDialog } from "../../store/pullDialog";
import { useActiveRoot } from "../../store/workspace";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { IconButton } from "../ui/IconButton";
import { McpIcon } from "../ui/McpIcon";

/** `src/app.ts:12-18`, `src/app.ts:7`, or with `(removed)` for old-file lines. */
export function referenceLabel({ path, startLine, endLine, removed }: CodeRef) {
  const lines = startLine === endLine ? `${startLine}` : `${startLine}-${endLine}`;
  return `${path}:${lines}${removed ? " (removed)" : ""}`;
}

/** A file and line span in the link blue; with `onRemove` it can be dropped from the composer. */
export function ReferenceChip({ reference, onRemove }: { reference: CodeRef; onRemove?: () => void }) {
  const label = referenceLabel(reference);
  return (
    <span className={`ref-chip${onRemove ? " is-removable" : ""}`} title={label}>
      <FileTypeIcon name={reference.path} size={12} />
      <span className="truncate">{label}</span>
      {onRemove && (
        <IconButton label="Remove reference" size="sm" onClick={onRemove}>
          <X size={12} />
        </IconButton>
      )}
    </span>
  );
}

interface SkillChipProps {
  name: string;
  /** Its content is showing above the composer. */
  open: boolean;
  onToggle: () => void;
  onRemove: () => void;
}

/** A skill written in the composer. A click shows what is in it. */
export function SkillChip({ name, open, onToggle, onRemove }: SkillChipProps) {
  return (
    <span className="ref-chip is-removable">
      <button
        type="button"
        className="ref-chip-open skill-chip-open"
        title={`Open /${name}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        // The composer keeps the focus.
        onMouseDown={(e) => e.preventDefault()}
        onClick={onToggle}
      >
        <Sparkles size={12} />
        <span className="truncate">/{name}</span>
      </button>
      <IconButton label="Remove skill" size="sm" onMouseDown={(e) => e.preventDefault()} onClick={onRemove}>
        <X size={12} />
      </IconButton>
    </span>
  );
}

/** An MCP server written in the composer. */
export function ServerChip({ id, onRemove }: { id: string; onRemove: () => void }) {
  return (
    <span className="ref-chip is-removable">
      <McpIcon id={id} size={12} />
      <span className="truncate">@{id}</span>
      <IconButton label="Remove server" size="sm" onMouseDown={(e) => e.preventDefault()} onClick={onRemove}>
        <X size={12} />
      </IconButton>
    </span>
  );
}

/** `octocat · app.ts:12`, or `octocat · #7` for a comment that is not on code. */
function commentLabel({ author, number, path, line, forge }: CommentRef) {
  if (!path) return `${author} · ${FORGES[forge ?? "github"].ref(number)}`;
  return `${author} · ${splitPath(path).name}${line ? `:${line}` : ""}`;
}

/** A pull request comment sent with a message. A click shows it in the pull request's dialog. */
export function CommentChip({ comment, onRemove }: { comment: CommentRef; onRemove?: () => void }) {
  const root = useActiveRoot();
  const show = usePullDialog((s) => s.show);
  const here = useGit((s) => (root ? s.byProject[root.id]?.overview?.forge : undefined));
  const from = comment.forge ?? "github";
  // Its number would name something else there.
  const isElsewhere = here != null && here !== from;
  const about = comment.path ? ` on ${comment.path}` : "";
  return (
    <span className={`ref-chip${onRemove ? " is-removable" : ""}`}>
      <button
        type="button"
        className="ref-chip-open"
        title={isElsewhere ? `This comment is from ${FORGES[from].name}` : `Open comment${about}`}
        disabled={!root || isElsewhere}
        onClick={() => root && show(root.id, comment.number, "messages", comment.commentId)}
      >
        <MessageSquare size={12} />
        <span className="truncate">{commentLabel(comment)}</span>
      </button>
      {onRemove && (
        <IconButton label="Remove comment" size="sm" onClick={onRemove}>
          <X size={12} />
        </IconButton>
      )}
    </span>
  );
}
