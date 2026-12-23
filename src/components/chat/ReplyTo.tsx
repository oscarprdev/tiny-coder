import { CornerDownRight } from "lucide-react";
import { requestLine } from "../../lib/chatLayout";
import type { Message } from "../../lib/types";
import { useCutTooltip } from "../ui/Tooltip";

/** Room left over the message gone to, clear of the top fade. */
const JUMP_ROOM = 24;

interface ReplyToProps {
  message: Message;
  /** The chat is about to scroll up, so it must stop following its end. */
  onJump: () => void;
}

/** Over an answer shown away from its message: names the request, and goes to it. */
export function ReplyTo({ message, onJump }: ReplyToProps) {
  const line = requestLine(message);
  const { handlers, tooltip } = useCutTooltip(line);

  const jump = (from: Element) => {
    const view = from.closest(".chat-scroll");
    const target = from.closest(".messages")?.querySelector(`[data-message-id="${CSS.escape(message.id)}"]`);
    if (!view || !target) return;
    const by = target.getBoundingClientRect().top - view.getBoundingClientRect().top - JUMP_ROOM;
    const top = Math.max(0, view.scrollTop + by);
    // Already in sight, or as far up as the chat goes: without a scroll it must keep following its end.
    if (top >= view.scrollTop) return;
    onJump();
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    view.scrollTo({ top, behavior: calm ? "auto" : "smooth" });
  };

  return (
    <>
      <button
        type="button"
        className="reply-to"
        aria-label={`Go to message: ${line}`}
        {...handlers}
        onClick={(e) => jump(e.currentTarget)}
      >
        <CornerDownRight size={13} />
        <span className="truncate">{line}</span>
      </button>
      {tooltip}
    </>
  );
}
