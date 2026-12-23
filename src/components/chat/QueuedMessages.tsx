import { useMemo } from "react";
import { ArrowUp, Split, X } from "lucide-react";
import { shownMessage, type QueuedMessage } from "../../lib/messageQueue";
import { isSettling, useWorkspace } from "../../store/workspace";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { UserMessage } from "./UserMessage";

interface QueuedMessagesProps {
  threadId: string;
  queue: QueuedMessage[];
  /** The thread's turn is running, so one can run next to it. */
  running: boolean;
}

/** The messages sent while the agent works, at the end of the chat until they are sent for real. */
export function QueuedMessages({ threadId, queue, running }: QueuedMessagesProps) {
  const sending = queue.some((m) => m.sending);
  const settling = useWorkspace((s) => isSettling(s, threadId));
  return queue.map((message) => (
    <QueuedItem key={message.id} threadId={threadId} message={message} running={running} sending={sending} settling={settling} />
  ));
}

interface QueuedItemProps {
  threadId: string;
  message: QueuedMessage;
  running: boolean;
  /** One of them is on its way: the others can't go until it has. */
  sending: boolean;
  /** The thread is being cleaned or removed: nothing can start in it. */
  settling: boolean;
}

function QueuedItem({ threadId, message, running, sending, settling }: QueuedItemProps) {
  const sendNow = useWorkspace((s) => s.sendNow);
  const runInParallel = useWorkspace((s) => s.runInParallel);
  const removeQueued = useWorkspace((s) => s.removeQueued);
  // Waiting needs no word: the dashed bubble says it. A held one never goes by itself, whatever runs.
  const state = message.sending ? "Sending" : message.held ? "Not sent" : null;
  const shown = useMemo(() => shownMessage(message), [message]);
  return (
    <UserMessage
      message={shown}
      pending={
        <div className="queued-actions" role="group" aria-label="Pending message">
          {state && <span className="queued-state">{state}</span>}
          {running && (
            <Button
              className="chip-btn"
              icon={<Split size={14} />}
              disabled={message.sending || settling}
              onClick={() => void runInParallel(threadId, message.id)}
            >
              Run in parallel
            </Button>
          )}
          <Button
            className="chip-btn"
            icon={<ArrowUp size={14} />}
            busy={message.sending}
            disabled={sending || settling}
            onClick={() => void sendNow(threadId, message.id)}
          >
            Send now
          </Button>
          <IconButton label="Remove" size="sm" disabled={message.sending || settling} onClick={() => removeQueued(threadId, message.id)}>
            <X size={14} />
          </IconButton>
        </div>
      }
    />
  );
}
