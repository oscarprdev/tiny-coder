import { useRef, type ReactNode } from "react";
import { Bot } from "lucide-react";
import { blinkBlock } from "../../lib/selectionPainter";
import { formatClock } from "../../lib/turns";
import type { Message } from "../../lib/types";
import { useAgentWindow } from "../../store/agentWindow";
import { useTooltip } from "../ui/Tooltip";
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
  const content = (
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
  );
  return (
    <div className={`message message-user${pending ? " is-pending" : ""}`} data-message-id={message.id}>
      {message.run && !pending ? (
        <div className="run-ask">
          <RunLabel run={message.run} />
          {content}
        </div>
      ) : (
        content
      )}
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

/** Over a message that went to a parallel run: opens it. */
function RunLabel({ run }: { run: string }) {
  const openWindow = useAgentWindow((s) => s.open);
  const { handlers, tooltip } = useTooltip("Open");
  return (
    <>
      <button type="button" className="run-label" {...handlers} onClick={() => openWindow(run)}>
        <Bot size={12} />
        Sent to sub-agent
      </button>
      {tooltip}
    </>
  );
}
