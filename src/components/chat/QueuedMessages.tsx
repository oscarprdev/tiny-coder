import { useMemo } from "react";
import { ArrowUp, Pencil, Split, SquarePen, Trash2 } from "lucide-react";
import { shownMessage, type QueuedMessage } from "../../lib/messageQueue";
import { isSettling, useActiveThread, useWorkspace } from "../../store/workspace";
import { Button } from "../ui/Button";
import { MenuItem } from "../ui/Menu";
import { useMoreMenu } from "../ui/MoreMenu";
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
  const updateQueued = useWorkspace((s) => s.updateQueued);
  const queuedToNewThread = useWorkspace((s) => s.queuedToNewThread);
  // The orchestrator's chat has no folder for another thread.
  const hasFolder = Boolean(useActiveThread()?.projectId);
  // One on its way can't be taken back, and a thread being cleaned or removed keeps what it has.
  const fixed = message.sending || settling;
  const { more } = useMoreMenu(
    (pick) => (
      <>
        {hasFolder && (
          <MenuItem
            icon={<SquarePen size={14} />}
            label="New thread"
            disabled={sending || settling}
            onSelect={pick(() => void queuedToNewThread(threadId, message.id))}
          />
        )}
        <MenuItem icon={<Pencil size={14} />} label="Update" disabled={fixed} onSelect={pick(() => updateQueued(threadId, message.id))} />
        <MenuItem icon={<Trash2 size={14} />} label="Remove" disabled={fixed} onSelect={pick(() => removeQueued(threadId, message.id))} />
      </>
    ),
    "sm",
    "chat-menu",
  );
  // Waiting needs no word: the dashed bubble says it. A held one never goes by itself, whatever runs.
  const state = message.sending ? "Sending" : message.held ? "Not sent" : null;
  const shown = useMemo(() => shownMessage(message), [message]);
  return (
    <UserMessage
      message={shown}
      pending={(copy) => (
        <div className="queued-actions" role="group" aria-label="Pending message">
          {state && <span className="queued-state">{state}</span>}
          {copy}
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
          {more}
        </div>
      )}
    />
  );
}
