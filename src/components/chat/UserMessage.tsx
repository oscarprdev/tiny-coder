import { useRef, type ReactNode } from "react";
import { authorCaption } from "../../lib/bots";
import { blinkBlock } from "../../lib/selectionPainter";
import { formatClock } from "../../lib/turns";
import type { Message } from "../../lib/types";
import { useBots } from "../../store/bots";
import { useActiveThread } from "../../store/workspace";
import { CopyButton } from "./CopyButton";
import { ExpandableText } from "./ExpandableText";
import { CommentChip, ReferenceChip } from "./ReferenceChip";

interface UserMessageProps {
  message: Message;
  /**
   * It waits to be sent, so it names its files too, and shows this under it instead of its time and
   * Copy. `copy` is that same button, to place among them.
   */
  pending?: (copy: ReactNode) => ReactNode;
}

/** A message of the user's, with what was sent with it. */
export function UserMessage({ message, pending }: UserMessageProps) {
  const bubble = useRef<HTMLDivElement>(null);
  const threadId = useActiveThread()?.id;
  /** Over one a bot wrote, by name while it is there. */
  const caption = useBots((s) => {
    if (!message.botId) return null;
    const name = s.list?.find((b) => b.id === message.botId)?.name ?? "a bot";
    return authorCaption(message.botId, s.list?.find((b) => b.threadId === threadId)?.id ?? null, name);
  });
  const comments = message.comments ?? [];
  const files = pending ? message.attachments : [];
  const copy = (
    <CopyButton
      text={message.text}
      label="Copy message"
      className={pending ? "queued-copy" : undefined}
      onCopied={() => blinkBlock(bubble.current)}
    />
  );
  return (
    <div className={`message message-user${pending ? " is-pending" : ""}`} data-message-id={message.id}>
      {caption && <span className="message-author">{caption}</span>}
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
      {pending ? (
        pending(copy)
      ) : (
        <div className="user-meta">
          <time dateTime={new Date(message.createdAt).toISOString()}>{formatClock(message.createdAt)}</time>
          {copy}
        </div>
      )}
    </div>
  );
}
