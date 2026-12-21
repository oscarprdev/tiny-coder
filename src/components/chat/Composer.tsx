import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Asterisk, Plus } from "lucide-react";
import { useActiveThread, useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";

export function Composer() {
  const thread = useActiveThread();
  const agentName = useWorkspace((s) => s.agentName);
  const sending = useWorkspace((s) => (thread ? (s.sending[thread.id] ?? false) : false));
  const sendMessage = useWorkspace((s) => s.sendMessage);
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  // Grow with the content up to a cap, then scroll.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  useLayoutEffect(() => {
    ref.current?.focus();
  }, [thread?.id]);

  const canSend = text.trim().length > 0 && !sending;

  const submit = async () => {
    if (!canSend) return;
    const value = text;
    setText("");
    const ok = await sendMessage(value);
    if (!ok) setText(value);
  };

  return (
    <div className="composer-wrap">
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <IconButton label="Attach (coming soon)" disabled>
          <Plus size={16} />
        </IconButton>
        <textarea
          ref={ref}
          rows={1}
          value={text}
          placeholder="Ask anything, @ tools, or / for commands..."
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <div className="composer-meta">
          <span className="composer-model">
            <Asterisk size={13} />
            {agentName}
          </span>
          <span className="text-3">High</span>
        </div>
        <button type="submit" className="send-btn" disabled={!canSend} aria-label="Send message" title="Send (↩)">
          <ArrowUp size={15} strokeWidth={2.5} />
        </button>
      </form>
    </div>
  );
}
