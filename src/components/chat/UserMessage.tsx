import { useRef, type ReactNode } from "react";
import { blinkBlock } from "../../lib/selectionPainter";
import { formatClock } from "../../lib/turns";
import type { Message } from "../../lib/types";
import { CopyButton } from "./CopyButton";
import { ExpandableText } from "./ExpandableText";
import { CommentChip, ReferenceChip } from "./ReferenceChip";

/**
 * A message of the user's, with what was sent with it. `pending`: it waits to be sent, so it names
 * its files too, and shows this under it instead of its time and Copy.
 */
export function UserMessage({ message, pending }: { message: Message; pending?: ReactNode }) {
  const bubble = useRef<HTMLDivElement>(null);
  const comments = message.comments ?? [];
  const files = pending ? message.attachments : [];
  return (
    <div className={`message message-user${pending ? " is-pending" : ""}`}>
      <div className="bubble" ref={bubble}>
        {(message.references.length > 0 || comments.length > 0 || files.length > 0) && (
          <div className="bubble-refs">
            {comments.map((c) => (
              <CommentChip key={c.commentId} comment={c} />
            ))}
            {message.references.map((r, i) => (
              <ReferenceChip key={i} reference={r} />
            ))}
            {files.map((file) => (
              <span key={file.id} className="attach-chip is-fixed" title={file.name}>
                <span className="truncate">{file.name}</span>
              </span>
            ))}
          </div>
        )}
        <ExpandableText text={message.text} />
      </div>
      {pending ?? (
        <div className="user-meta">
          <time dateTime={new Date(message.createdAt).toISOString()}>{formatClock(message.createdAt)}</time>
          <CopyButton text={message.text} label="Copy message" onCopied={() => blinkBlock(bubble.current)} />
        </div>
      )}
    </div>
  );
}
