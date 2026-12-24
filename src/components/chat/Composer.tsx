import { use, useCallback, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Plug, Plus, Square, Upload, X } from "lucide-react";
import { pickAttachments } from "../../lib/commands";
import { ORCHESTRATOR } from "../../lib/bots";
import { MAX_ATTACHMENTS } from "../../lib/messageQueue";
import { providerOf, PROVIDERS } from "../../lib/providers";
import type { AttachmentInfo } from "../../lib/types";
import { NO_THREAD, useComposerDrafts } from "../../store/composerDrafts";
import { reportError } from "../../store/toasts";
import { useBots } from "../../store/bots";
import { useModelFor, useNoBotModel } from "../../store/models";
import { useReferences, useThreadComments, useThreadReferences } from "../../store/references";
import { ChatPreview, useSkillPreview } from "../../store/skillPreview";
import { recordSkills, sentSkills, type CommandId } from "../../lib/slash";
import { useGemLight } from "../../lib/useGemLight";
import { useUi } from "../../store/ui";
import { ChatScope, useActiveRoot, useActiveThread, useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, useMenuAnchor } from "../ui/Menu";
import { ComposerField, type ComposerFieldHandle } from "./ComposerField";
import { EffortPicker } from "./EffortPicker";
import { ModelPicker } from "./ModelPicker";
import { PermissionPicker } from "./PermissionPicker";
import { CommentChip, ReferenceChip } from "./ReferenceChip";
import { UsagePopover } from "./UsagePopover";
import { useComposerTokens } from "./useComposerTokens";
import { useTooltip } from "../ui/Tooltip";

const NO_ATTACHMENTS: AttachmentInfo[] = [];
/** Gap between the controls (see `.composer-bar` in app.css). */
const ROW_GAP = 8;
/** The composer's padding and border in one row, and stacked (see `.composer` and `.is-stacked` in app.css). */
const ROW_PADDING = 8 + 7 + 2;
const STACKED_PADDING = 16 + 8 + 2;
/** The stacked controls bar sits this far left of the text's edge. */
const BAR_OUTSET = 8;

/**
 * What the composer needs in each layout, from the measured controls (`+`, the pickers,
 * send): `stacked` is the controls row alone below the text, the narrowest it gets;
 * `oneRow` also leaves the text as much room beside them as that row takes.
 */
function composerWidths(form: HTMLElement) {
  const bar = form.querySelector(".composer-bar");
  const controls = [".icon-btn", ".composer-meta", ".send-btn"].map((s) => bar?.querySelector<HTMLElement>(s)?.offsetWidth ?? 0);
  const controlsRow = controls.reduce((sum, w) => sum + w, 0) + ROW_GAP * (controls.length - 1);
  return {
    stacked: controlsRow - BAR_OUTSET + STACKED_PADDING,
    oneRow: controlsRow + ROW_GAP + controlsRow + ROW_PADDING,
  };
}

const fieldInUse = () => document.activeElement?.matches("input, textarea, [contenteditable]:not([contenteditable=false])") ?? false;

/** The space the chat column puts around the composer, left and right. */
function wrapPadding(form: HTMLElement) {
  const style = getComputedStyle(form.parentElement ?? form);
  return parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
}

export function Composer() {
  const scope = use(ChatScope);
  const thread = useActiveThread();
  const sending = useWorkspace((s) => (thread ? (s.sending[thread.id] ?? false) : false));
  const sendMessage = useWorkspace((s) => s.sendMessage);
  const stopTurn = useWorkspace((s) => s.stopTurn);
  const cleanThread = useWorkspace((s) => s.cleanThread);
  const summarizeThread = useWorkspace((s) => s.summarizeThread);
  // Each thread keeps its own unsent text, so the sidebar can show a draft in a thread that is not open.
  const draftKey = thread?.id ?? NO_THREAD;
  const text = useComposerDrafts((s) => s.text[draftKey] ?? "");
  const setDraft = useComposerDrafts((s) => s.set);
  const setText = (value: string) => setDraft(draftKey, value);
  // In the store, like the text: the composer is not always mounted.
  const attachments = useComposerDrafts((s) => s.attachments[draftKey]) ?? NO_ATTACHMENTS;
  const changeAttachments = useComposerDrafts((s) => s.setAttachments);
  const setAttachments = (change: (list: AttachmentInfo[]) => AttachmentInfo[]) => changeAttachments(draftKey, change);
  const references = useThreadReferences(thread?.id);
  const setReferences = useReferences((s) => s.set);
  const removeReference = useReferences((s) => s.remove);
  const comments = useThreadComments(thread?.id);
  const setComments = useReferences((s) => s.setComments);
  const removeComment = useReferences((s) => s.removeComment);
  const focusSeq = useReferences((s) => s.focusSeq[draftKey] ?? 0);
  const setComposerMinWidth = useUi((s) => s.setComposerMinWidth);
  /** The text outgrew one line: stays set until the composer is empty, so the layout does not flip while typing. */
  const [textStacked, setTextStacked] = useState(false);
  /** Too narrow to leave the text as much room as the controls row takes. */
  const [narrow, setNarrow] = useState(false);
  // The controls are beside the text or below it, never anything in between.
  const stacked = textStacked || narrow;
  const menu = useMenuAnchor();
  const ref = useRef<ComposerFieldHandle>(null);
  const formRef = useRef<HTMLFormElement>(null);
  useGemLight(formRef);
  const typed = text.trim().length > 0;
  // A scoped chat takes nothing until it is read: a message sent first would stand for its history.
  const unread = useWorkspace((s) => scope !== null && s.messages[scope] === undefined);
  const noModel = useNoBotModel(thread);
  const canSend = typed && !unread && !noModel;
  // While a turn runs, a message can still be sent: it waits in the chat (`QueuedMessages`).
  const showStop = sending && !typed;
  const sendTip = useTooltip(showStop ? "Stop" : "Send", showStop ? undefined : "↩");

  const root = useActiveRoot();
  const model = useModelFor(thread);
  /** The `/usage` popover. */
  const [usageOpen, setUsageOpen] = useState(false);
  const closeUsage = useCallback(() => setUsageOpen(false), []);
  // In the store: the skill cards of the history open it too.
  const previewOpen = useSkillPreview((s) => s.open);
  const togglePreview = useSkillPreview((s) => s.toggle);
  const closePreview = useSkillPreview((s) => s.close);
  const ownPreview = use(ChatPreview);
  // All but `usage` run on a thread with Claude Code; the list says why when they cannot.
  const commandOff = (id: CommandId) => {
    if (id === "usage") return null;
    if (!thread) return "Open a thread first";
    return PROVIDERS[providerOf(model)].commands ? null : "Commands need Claude Code";
  };
  const runCommand = (id: CommandId) => {
    if (id === "usage") setUsageOpen(true);
    else if (thread) void (id === "clean" ? cleanThread(thread.id) : summarizeThread(thread.id));
  };
  // A `/` (skills) or `@` (MCP servers) token at the caret opens its list above the composer.
  const tokens = useComposerTokens({
    text,
    setText,
    textKey: draftKey,
    // The orchestrator's chat has no folder, and lists the home folder's skills.
    rootId: root?.id ?? (thread?.projectId === "" ? "" : undefined),
    model,
    field: ref,
    preview: ownPreview ?? { open: previewOpen, toggle: togglePreview, close: closePreview },
    commands: { off: commandOff, run: runCommand },
    onCover: closeUsage,
  });

  // The field grows by itself; an empty one goes back to one row.
  useLayoutEffect(() => {
    if (!text) setTextStacked(false);
  }, [text]);

  // The sidebars and the panel resize the composer; the pickers resize with the model's name.
  useLayoutEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const check = () => {
      const widths = composerWidths(form);
      // Text on the top row as soon as it would not keep its room beside the controls...
      setNarrow(form.offsetWidth < widths.oneRow);
      // ...and the window goes no narrower than the stacked composer (and the sidebars) needs. Only
      // the thread's says so: the others are in places of a fixed minimum.
      if (scope === null) setComposerMinWidth(Math.ceil(widths.stacked + wrapPadding(form)));
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(form);
    const meta = form.querySelector(".composer-meta");
    if (meta) observer.observe(meta);
    return () => {
      observer.disconnect();
      if (scope === null) setComposerMinWidth(null);
    };
  }, [scope, setComposerMinWidth]);

  /** The bot whose chat this is, when it is not the open thread's. */
  const botId = useBots((s) => (scope === null ? null : (s.list?.find((b) => b.threadId === scope)?.id ?? null)));
  const picked = useBots((s) => botId !== null && s.focus === botId);
  const seen = useRef({ draftKey, focusSeq });
  // The thread's composer takes the focus as it comes. Of the Bots view's two, the picked bot's does,
  // else the orchestrator's, and neither from a field in use unless something was put in it.
  useLayoutEffect(() => {
    const put = seen.current.draftKey === draftKey && focusSeq > seen.current.focusSeq;
    seen.current = { draftKey, focusSeq };
    const wanted = picked || (botId === ORCHESTRATOR && useBots.getState().focus === null);
    if (scope === null || put || (wanted && !fieldInUse())) ref.current?.focus();
    if (picked) useBots.setState({ focus: null });
  }, [thread?.id, focusSeq, botId, picked]);

  const submit = async () => {
    if (!canSend) return;
    closeUsage();
    tokens.closePreview();
    const value = text;
    const files = attachments;
    const refs = references;
    const linked = comments;
    const threadId = thread?.id;
    tokens.forgetTyping();
    setText("");
    setAttachments(() => []);
    if (threadId) {
      setReferences(threadId, []);
      setComments(threadId, []);
    }
    const sent = sentSkills(value, tokens.skills ?? []);
    // Recorded once the message is saved, so a failed send leaves the recents alone.
    const ok = await sendMessage(value, files, refs, linked, () => {
      const { recentSkills, setRecentSkills } = useUi.getState();
      setRecentSkills(recordSkills(recentSkills, sent));
    }, scope ?? undefined);
    if (!ok) {
      setText(value);
      setAttachments(() => files);
      if (threadId) {
        setReferences(threadId, refs);
        setComments(threadId, linked);
      }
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
        ref={formRef}
        className={`composer gem-border${stacked ? " is-stacked" : ""}`}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {tokens.list}
        {usageOpen && <UsagePopover onClose={closeUsage} />}
        {tokens.preview}
        {(comments.length > 0 || references.length > 0 || attachments.length > 0) && (
          <div className="composer-chips">
            {comments.map((c) => (
              <CommentChip key={c.commentId} comment={c} onRemove={() => thread && removeComment(thread.id, c.commentId)} />
            ))}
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
        {/* One per thread, so no caret or undo history crosses over. */}
        <ComposerField
          key={draftKey}
          ref={ref}
          {...tokens.field}
          placeholder="Ask anything, @ tools, / commands"
          stacked={stacked}
          onOutgrow={() => setTextStacked(true)}
          onKeyDown={(e) => {
            if (tokens.onKeyDown(e)) return;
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
            <Menu anchor={menu.anchor} width={190} className="chat-menu" onClose={menu.close}>
              <MenuItem
                icon={<Upload size={14} />}
                label="Upload files"
                disabled={attachments.length >= MAX_ATTACHMENTS}
                onSelect={() => void upload()}
              />
              <MenuItem
                icon={<Plug size={14} />}
                label="Use MCP"
                onSelect={() => {
                  menu.close();
                  tokens.mentionServer();
                }}
              />
            </Menu>
          )}
          <div className="composer-meta">
            <ModelPicker />
            <EffortPicker />
            <PermissionPicker />
          </div>
          {showStop ? (
            <button
              type="button"
              className="send-btn is-stop"
              aria-label="Stop"
              onClick={() => thread && void stopTurn(thread.id)}
              {...sendTip.handlers}
            >
              <Square size={11} fill="currentColor" strokeWidth={0} />
            </button>
          ) : (
            <button type="submit" className="send-btn" disabled={!canSend} aria-label="Send" {...sendTip.handlers}>
              <ArrowUp size={15} strokeWidth={2.5} />
            </button>
          )}
          {sendTip.tooltip}
        </div>
      </form>
    </div>
  );
}
