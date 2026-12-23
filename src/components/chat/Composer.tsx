import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Plug, Plus, Square, Upload, X } from "lucide-react";
import { pickAttachments } from "../../lib/commands";
import { providerOf, PROVIDERS } from "../../lib/providers";
import type { AttachmentInfo } from "../../lib/types";
import { NO_THREAD, useComposerDrafts } from "../../store/composerDrafts";
import { useMcp } from "../../store/mcp";
import { reportError } from "../../store/toasts";
import { useModelFor } from "../../store/models";
import { useReferences, useThreadComments, useThreadReferences } from "../../store/references";
import { useSkillPreview } from "../../store/skillPreview";
import { useRootSkills, useSkills } from "../../store/skills";
import {
  holdHighlight,
  recordSkills,
  sentSkills,
  serverRows,
  serverSections,
  slashSections,
  visibleRows,
  type CommandId,
  type Highlight,
  type SlashItem,
  type SlashRow,
} from "../../lib/slash";
import { removeChip, segmentText, typingAfterEdit, type Chip } from "../../lib/composerText";
import { tokenAt, type Known } from "../../lib/skillTokens";
import { useGemLight } from "../../lib/useGemLight";
import { useUi } from "../../store/ui";
import { useActiveRoot, useActiveThread, useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, useMenuAnchor } from "../ui/Menu";
import { ComposerField, type ComposerFieldHandle } from "./ComposerField";
import { EffortPicker } from "./EffortPicker";
import { ModelPicker } from "./ModelPicker";
import { PermissionPicker } from "./PermissionPicker";
import { CommentChip, ReferenceChip } from "./ReferenceChip";
import { SkillPopover } from "./SkillPopover";
import { SkillPreview } from "./SkillPreview";
import { UsagePopover } from "./UsagePopover";
import { useTooltip } from "../ui/Tooltip";

/** Files per message; Rust enforces the same limit. */
const MAX_ATTACHMENTS = 10;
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

/** The space the chat column puts around the composer, left and right. */
function wrapPadding(form: HTMLElement) {
  const style = getComputedStyle(form.parentElement ?? form);
  return parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
}

export function Composer() {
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
  const focusSeq = useReferences((s) => s.focusSeq);
  const setComposerMinWidth = useUi((s) => s.setComposerMinWidth);
  const openSettings = useUi((s) => s.openSettings);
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
  const canSend = text.trim().length > 0;
  // While a turn runs, a message can still be sent: it waits in the chat (`QueuedMessages`).
  const showStop = sending && !canSend;
  const sendTip = useTooltip(showStop ? "Stop" : "Send", showStop ? undefined : "↩");

  // A `/` (skills) or `@` (MCP servers) token at the caret opens its list above the composer.
  const root = useActiveRoot();
  const model = useModelFor(thread);
  const loadSkills = useSkills((s) => s.load);
  const skills = useRootSkills(root?.id, model);
  const loadServers = useMcp((s) => s.load);
  const servers = useMcp((s) => s.servers);
  /** The caret in the text; null (the end) until the field reports it. */
  const [caret, setCaret] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  /** Start of the token Esc closed; the list stays closed until that token is gone. */
  const [dismissed, setDismissed] = useState<number | null>(null);
  /** The highlighted row of the list; null for the first one. */
  const [held, setHeld] = useState<Highlight | null>(null);
  /** The `/usage` popover. */
  const [usageOpen, setUsageOpen] = useState(false);
  const closeUsage = useCallback(() => setUsageOpen(false), []);
  /** Where typing left the caret; it only counts while the draft is still the text typed. */
  const [typing, setTyping] = useState<{ key: string; text: string; at: number } | null>(null);
  const typingAt = typing && typing.key === draftKey && typing.text === text ? typing.at : null;
  // A chip per finished token in the text, and the skill content that is open: a chip's or a card's.
  const hasSlash = text.includes("/");
  const hasAt = text.includes("@");
  const known = useMemo<Known>(
    () => ({
      "/": new Set((skills ?? []).map((s) => s.name)),
      "@": new Set((servers ?? []).filter((s) => s.state !== "disconnected").map((s) => s.id)),
    }),
    [skills, servers],
  );
  const segments = useMemo(() => segmentText(text, known, typingAt), [text, known, typingAt]);
  const preview = useSkillPreview((s) => s.open);
  const togglePreview = useSkillPreview((s) => s.toggle);
  const closePreview = useSkillPreview((s) => s.close);
  // A chip's content goes with its chip; a card's needs none.
  const previewShown =
    preview && (preview.from === "card" || segments.some((s) => s.kind === "chip" && s.mark === "/" && s.name === preview.name))
      ? preview
      : null;
  const atCaret = focused ? tokenAt(text, Math.min(caret ?? text.length, text.length)) : null;
  // A chip is finished: the caret right after it opens no list.
  const token = segments.some((s) => s.kind === "chip" && s.start === atCaret?.start) ? null : atCaret;
  const wantsList = token !== null && token.start !== dismissed;
  const wantsServers = wantsList && token.mark === "@";
  const wantsSkills = wantsList && !wantsServers;
  const listOpen = wantsServers ? servers !== null : wantsSkills && skills !== undefined;
  // All but `usage` run on a thread with Claude Code; the list says why when they cannot.
  const commandOff = (id: CommandId) => {
    if (id === "usage") return null;
    if (!thread) return "Open a thread first";
    return PROVIDERS[providerOf(model)].commands ? null : "Commands need Claude Code";
  };
  const itemOff = (item: SlashItem) => {
    if (item.kind === "command") return commandOff(item.id);
    if (item.kind !== "server") return null;
    const { name, mcp } = PROVIDERS[providerOf(model)];
    if (!mcp) return `${name} can't use MCP servers`;
    return item.server.state === "expired" ? "Reconnect it in MCP settings" : null;
  };
  const recent = useUi((s) => s.recentSkills);
  const folded = useUi((s) => s.foldedSkills);
  const toggleSection = useUi((s) => s.toggleSkillSection);
  const query = token?.query ?? "";
  const sections = !listOpen
    ? []
    : wantsServers
      ? serverSections(servers ?? [], query)
      : slashSections(skills ?? [], query, { commands: true, recent, folded });
  const rows = listOpen && wantsServers ? serverRows(sections, query) : visibleRows(sections);
  const highlight = holdHighlight(rows, query, held);
  // Kept while rendering, so rows that arrive late can't move the highlight to another skill.
  if (highlight.held !== held) setHeld(highlight.held);
  const activeIndex = highlight.index;
  const highlightRow = (index: number) => {
    const row = rows[index];
    if (row) setHeld({ query, key: row.key });
  };
  // Only keyboard keys the list uses are taken while it has rows; otherwise Enter still sends.
  const listKeys = listOpen && rows.length > 0;

  // Read the folder when the list opens (the cached one shows meanwhile) and when the folder or provider changes.
  useEffect(() => {
    if (wantsSkills && root) void loadSkills(root.id, model);
  }, [wantsSkills, root?.id, model, loadSkills]);

  // A draft may already hold a skill (another thread's, or pasted), which needs the list too.
  useEffect(() => {
    if (hasSlash && root) void loadSkills(root.id, model);
  }, [hasSlash, root?.id, model, loadSkills]);

  // The same for the servers.
  useEffect(() => {
    if (wantsServers || hasAt) void loadServers();
  }, [wantsServers, hasAt, loadServers]);

  // Esc only closes the token it was pressed in.
  useEffect(() => {
    if (!token) setDismissed(null);
  }, [token === null]);

  // Another thread has another text: its caret is not known yet.
  useEffect(() => {
    setCaret(null);
    setTyping(null);
    closeUsage();
    closePreview();
  }, [draftKey, closeUsage, closePreview]);

  // The list, the usage popover and a skill's content share the place above the composer.
  useEffect(() => {
    if (!wantsList) return;
    closeUsage();
    closePreview();
  }, [wantsList, closeUsage, closePreview]);

  // And the other way round: a skill's content takes that place from the usage popover and from
  // the list of a token still being typed.
  useEffect(() => {
    if (!preview) return;
    closeUsage();
    if (token) setDismissed(token.start);
  }, [preview]);

  const edit = (value: string, at: number, byTyping: boolean) => {
    const open = typingAfterEdit(text, segments, value, at, byTyping);
    setTyping(open === null ? null : { key: draftKey, text: value, at: open });
    setText(value);
    setCaret(at);
    setHeld(null);
    closePreview();
  };

  const dropChip = (chip: Chip) => {
    const next = removeChip(text, chip);
    // The caret may end up right after another token: that must not open its list.
    setDismissed(tokenAt(next.text, next.caret)?.start ?? null);
    ref.current?.focus();
    ref.current?.placeCaret(next.caret);
    setText(next.text);
    setCaret(next.caret);
    closePreview();
  };

  /** What acts at once leaves no text behind: only its token is removed. */
  const dropToken = () => {
    if (!token) return;
    const pos = Math.min(caret ?? text.length, text.length);
    ref.current?.focus();
    ref.current?.placeCaret(token.start);
    setText(text.slice(0, token.start) + text.slice(pos));
    setCaret(token.start);
    setHeld(null);
  };

  const runCommand = (id: CommandId) => {
    dropToken();
    if (id === "usage") setUsageOpen(true);
    else if (thread) void (id === "clean" ? cleanThread(thread.id) : summarizeThread(thread.id));
  };

  const selectItem = (item: SlashItem) => {
    if (itemOff(item)) return;
    if (item.kind === "command") runCommand(item.id);
    else if (item.kind === "settings") {
      dropToken();
      openSettings("mcp");
    } else insertName(item.name);
  };

  /** Enter or Tab on a row of the list: a title row folds, the others are picked. */
  const activateRow = (row: SlashRow) => {
    if (row.kind === "heading") toggleSection(row.section);
    else selectItem(row.item);
  };

  const insertName = (name: string) => {
    if (!token) return;
    const pos = Math.min(caret ?? text.length, text.length);
    const after = text.slice(pos);
    const gap = /^\s/.test(after) ? "" : " ";
    const inserted = `${token.mark}${name}${gap}`;
    const next = text.slice(0, token.start) + inserted + after;
    // Past the space that was already there, when there was one.
    const at = token.start + inserted.length + (gap ? 0 : 1);
    ref.current?.focus();
    ref.current?.placeCaret(at);
    setTyping(null);
    setText(next);
    setCaret(at);
    setHeld(null);
  };

  /** Opens the servers' list by typing its `@` at the caret, after a space where it needs one. */
  const mentionServer = () => {
    menu.close();
    const pos = Math.min(caret ?? text.length, text.length);
    const typed = tokenAt(text, pos)?.mark === "@" ? "" : /\S$/.test(text.slice(0, pos)) ? " @" : "@";
    const next = text.slice(0, pos) + typed + text.slice(pos);
    const at = pos + typed.length;
    ref.current?.focus();
    ref.current?.placeCaret(at);
    setTyping({ key: draftKey, text: next, at });
    setText(next);
    setCaret(at);
    setHeld(null);
    setDismissed(null);
  };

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
      // ...and the window goes no narrower than the stacked composer (and the sidebars) needs.
      setComposerMinWidth(Math.ceil(widths.stacked + wrapPadding(form)));
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(form);
    const meta = form.querySelector(".composer-meta");
    if (meta) observer.observe(meta);
    return () => {
      observer.disconnect();
      setComposerMinWidth(null);
    };
  }, [setComposerMinWidth]);

  useLayoutEffect(() => {
    ref.current?.focus();
  }, [thread?.id, focusSeq]);

  const submit = async () => {
    if (!canSend) return;
    closeUsage();
    closePreview();
    const value = text;
    const files = attachments;
    const refs = references;
    const linked = comments;
    const threadId = thread?.id;
    setTyping(null);
    setText("");
    setAttachments(() => []);
    if (threadId) {
      setReferences(threadId, []);
      setComments(threadId, []);
    }
    const sent = sentSkills(value, skills ?? []);
    // Recorded once the message is saved, so a failed send leaves the recents alone.
    const ok = await sendMessage(value, files, refs, linked, () => {
      const { recentSkills, setRecentSkills } = useUi.getState();
      setRecentSkills(recordSkills(recentSkills, sent));
    });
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
        {listOpen && (
          <SkillPopover
            // The two lists are different ones: none scrolls or unfolds from where the other was.
            key={token?.mark}
            mark={wantsServers ? "@" : "/"}
            empty={!wantsServers ? "No commands or skills found" : query ? "No servers found" : "No servers connected"}
            sections={sections}
            rows={rows}
            active={activeIndex}
            provider={providerOf(model)}
            onActive={highlightRow}
            onSelect={selectItem}
            onToggle={toggleSection}
            itemOff={itemOff}
          />
        )}
        {usageOpen && <UsagePopover onClose={closeUsage} />}
        {previewShown && root && (
          <SkillPreview
            key={`${previewShown.from}:${previewShown.model}:${previewShown.name}`}
            rootId={root.id}
            model={previewShown.model}
            name={previewShown.name}
            onClose={closePreview}
          />
        )}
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
          segments={segments}
          placeholder="Ask anything, @ tools, / commands"
          listOpen={listOpen}
          openSkill={previewShown?.from === "chip" ? previewShown.name : null}
          stacked={stacked}
          onEdit={edit}
          onCaret={setCaret}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onToggleSkill={(name) => togglePreview(name, model, "chip")}
          onRemoveChip={dropChip}
          onOutgrow={() => setTextStacked(true)}
          onKeyDown={(e) => {
            if (listOpen && token && !e.nativeEvent.isComposing) {
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissed(token.start);
                return;
              }
              if (listKeys && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                e.preventDefault();
                const step = e.key === "ArrowDown" ? 1 : -1;
                highlightRow((activeIndex + step + rows.length) % rows.length);
                return;
              }
              if (listKeys && !e.shiftKey && (e.key === "Enter" || e.key === "Tab")) {
                e.preventDefault();
                const row = rows[activeIndex];
                if (row) activateRow(row);
                return;
              }
            }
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
              <MenuItem icon={<Plug size={14} />} label="Use MCP" onSelect={mentionServer} />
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
