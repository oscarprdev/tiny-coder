import { X } from "lucide-react";
import type { CodeRef } from "../../lib/types";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { IconButton } from "../ui/IconButton";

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
