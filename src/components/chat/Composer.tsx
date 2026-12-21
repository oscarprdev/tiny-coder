import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Plus, Upload, X } from "lucide-react";
import { pickAttachments } from "../../lib/commands";
import type { AttachmentInfo } from "../../lib/types";
import { reportError } from "../../store/toasts";
import { useReferences, useThreadReferences } from "../../store/references";
import { useActiveThread, useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, useMenuAnchor } from "../ui/Menu";
import { EffortPicker } from "./EffortPicker";
import { ModelPicker } from "./ModelPicker";
import { ReferenceChip } from "./ReferenceChip";
import { useTooltip } from "../ui/Tooltip";

const MAX_HEIGHT = 240;
/** Height of the textarea with one line of text; taller content means the text outgrew its row. */
const ONE_LINE_HEIGHT = 30;
/** Files per message; Rust enforces the same limit. */
const MAX_ATTACHMENTS = 10;

export function Composer() {
  const thread = useActiveThread();
  const sending = useWorkspace((s) => (thread ? (s.sending[thread.id] ?? false) : false));
  const sendMessage = useWorkspace((s) => s.sendMessage);
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<AttachmentInfo[]>([]);
  const references = useThreadReferences(thread?.id);
  const setReferences = useReferences((s) => s.set);
  const removeReference = useReferences((s) => s.remove);
  const focusSeq = useReferences((s) => s.focusSeq);
  /** Controls below the text instead of beside it. Set when the text outgrows one line, cleared when it is empty. */
  const [stacked, setStacked] = useState(false);
  const menu = useMenuAnchor();
  const ref = useRef<HTMLTextAreaElement>(null);
  const sendTip = useTooltip("Send", "↩");

  // One line by default; grow with the content up to a cap, then scroll.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    if (!text) setStacked(false);
    else if (!stacked && el.scrollHeight > ONE_LINE_HEIGHT) setStacked(true);
    const next = Math.min(el.scrollHeight, MAX_HEIGHT);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT ? "auto" : "hidden";
  }, [text, stacked]);

  useLayoutEffect(() => {
    ref.current?.focus();
  }, [thread?.id, focusSeq]);

  const canSend = text.trim().length > 0 && !sending;

  const submit = async () => {
    if (!canSend) return;
    const value = text;
    const files = attachments;
    const refs = references;
    const threadId = thread?.id;
    setText("");
    setAttachments([]);
    if (threadId) setReferences(threadId, []);
    const ok = await sendMessage(value, files, refs);
    if (!ok) {
      setText(value);
      setAttachments(files);
      if (threadId) setReferences(threadId, refs);
    }
  };

  const upload = async () => {
    menu.close();
    try {
      const picked = await pickAttachments(MAX_ATTACHMENTS - attachments.length);
      if (picked.length > 0) setAttachments((list) => [...list, ...picked].slice(0, MAX_ATTACHMENTS));
    } catch (e) {
      reportError(e);
    }
    ref.current?.focus();
  };

  return (
    <div className="composer-wrap">
      <form
        className={`composer${stacked ? " is-stacked" : ""}`}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {(references.length > 0 || attachments.length > 0) && (
          <div className="composer-chips">
            {references.map((r) => (
              <ReferenceChip key={r.id} reference={r} onRemove={() => thread && removeReference(thread.id, r.id)} />
            ))}
            {attachments.map((file) => (
              <span key={file.id} className="attach-chip">
                <span className="truncate">{file.name}</span>
                <IconButton
                  label={`Remove ${file.name}`}
                  size="sm"
                  onClick={() => setAttachments((list) => list.filter((a) => a.id !== file.id))}
                >
                  <X size={12} />
                </IconButton>
              </span>
            ))}
          </div>
        )}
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
        <div className="composer-bar">
          <IconButton
            label="Add context"
            tooltipOver=".composer"
            aria-haspopup="menu"
            aria-expanded={menu.anchor !== null}
            onClick={(e) => (menu.anchor ? menu.close() : menu.openAt(e))}
          >
            <Plus size={16} />
          </IconButton>
          {menu.anchor && (
            <Menu anchor={menu.anchor} width={190} onClose={menu.close}>
              <MenuItem
                icon={<Upload size={14} />}
                label="Upload files"
                disabled={attachments.length >= MAX_ATTACHMENTS}
                onSelect={() => void upload()}
              />
            </Menu>
          )}
          <div className="flex-1" />
          <div className="composer-meta">
            <ModelPicker />
            <EffortPicker />
          </div>
          <button type="submit" className="send-btn" disabled={!canSend} aria-label="Send" {...sendTip.handlers}>
            <ArrowUp size={15} strokeWidth={2.5} />
          </button>
          {sendTip.tooltip}
        </div>
      </form>
    </div>
  );
}
