import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Asterisk, Plus } from "lucide-react";
import { useActiveThread, useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { useTooltip } from "../ui/Tooltip";
import { BranchBanner, useBranchGate } from "./BranchBanner";

const MAX_HEIGHT = 240;

export function Composer() {
  const thread = useActiveThread();
  const agentName = useWorkspace((s) => s.agentName);
  const sending = useWorkspace((s) => (thread ? (s.sending[thread.id] ?? false) : false));
  const sendMessage = useWorkspace((s) => s.sendMessage);
  const gate = useBranchGate();
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  const sendTip = useTooltip("Send", "↩");

  // One line by default; grow with the content up to a cap, then scroll.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    const next = Math.min(el.scrollHeight, MAX_HEIGHT);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT ? "auto" : "hidden";
  }, [text]);

  useLayoutEffect(() => {
    ref.current?.focus();
  }, [thread?.id]);

  const canSend = text.trim().length > 0 && !sending && gate.state === "ok";

  const submit = async () => {
    if (!canSend) return;
    const value = text;
    setText("");
    const ok = await sendMessage(value);
    if (!ok) setText(value);
  };

  return (
    <div className="composer-wrap">
      <BranchBanner gate={gate} />
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <IconButton label="Attach" disabled>
          <Plus size={16} />
        </IconButton>
        <textarea
          ref={ref}
          rows={1}
          value={text}
          placeholder="Ask anything, @ tools, / commands"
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
        <button type="submit" className="send-btn" disabled={!canSend} aria-label="Send" {...sendTip.handlers}>
          <ArrowUp size={15} strokeWidth={2.5} />
        </button>
        {sendTip.tooltip}
      </form>
    </div>
  );
}
