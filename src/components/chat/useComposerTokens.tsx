import { useEffect, useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { removeChip, segmentText, typingAfterEdit, type Chip } from "../../lib/composerText";
import { providerOf, PROVIDERS } from "../../lib/providers";
import { tokenAt, type Known } from "../../lib/skillTokens";
import {
  holdHighlight,
  serverRows,
  serverSections,
  slashSections,
  visibleRows,
  type CommandId,
  type Highlight,
  type SlashItem,
  type SlashRow,
} from "../../lib/slash";
import { useEscape } from "../../lib/useEscape";
import { useMcp } from "../../store/mcp";
import { useLocalSkillPreview, type SkillPreviewState } from "../../store/skillPreview";
import { useRootSkills, useSkills } from "../../store/skills";
import { useUi } from "../../store/ui";
import type { ComposerFieldHandle } from "./ComposerField";
import { SkillPopover } from "./SkillPopover";
import { SkillPreview } from "./SkillPreview";

interface TokenOptions {
  text: string;
  setText: (value: string) => void;
  /** Another key is another text, whose caret is not known. */
  textKey: string;
  /** The folder whose skills are listed, when there is one; empty for the orchestrator's chat, which has none. */
  rootId: string | undefined;
  model: string;
  field: RefObject<ComposerFieldHandle | null>;
  /** The composer's box, to float the list and the preview beside it rather than have them above it, inside. */
  anchor?: RefObject<HTMLElement | null>;
  /** Where the open preview is kept when the history opens it too; without it, here. */
  preview?: SkillPreviewState;
  /** The commands of the list, where there is a thread to run them on. */
  commands?: { off: (id: CommandId) => string | null; run: (id: CommandId) => void };
  /** The list or a preview takes the place of whatever else was over the composer. Keep it the same. */
  onCover?: () => void;
}

/**
 * The tokens of a composer's text: a `/` (skills) or `@` (MCP servers) token at the caret opens its
 * list, finished ones are chips, and a skill's chip shows what it says.
 */
export function useComposerTokens({ text, setText, textKey, rootId, model, field, anchor, preview: shared, commands, onCover }: TokenOptions) {
  const loadSkills = useSkills((s) => s.load);
  const skills = useRootSkills(rootId, model);
  const loadServers = useMcp((s) => s.load);
  const servers = useMcp((s) => s.servers);
  const openSettings = useUi((s) => s.openSettings);
  /** The caret in the text; null (the end) until the field reports it. */
  const [caret, setCaret] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  /** Start of the token Esc closed; the list stays closed until that token is gone. */
  const [dismissed, setDismissed] = useState<number | null>(null);
  /** The highlighted row of the list; null for the first one. */
  const [held, setHeld] = useState<Highlight | null>(null);
  /** Where typing left the caret; it only counts while the draft is still the text typed. */
  const [typing, setTyping] = useState<{ key: string; text: string; at: number } | null>(null);
  const typingAt = typing && typing.key === textKey && typing.text === text ? typing.at : null;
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
  const local = useLocalSkillPreview();
  const { open: preview, toggle: togglePreview, close: closePreview } = shared ?? local;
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
  const itemOff = (item: SlashItem) => {
    if (item.kind === "command") return commands?.off(item.id) ?? null;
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
      : slashSections(skills ?? [], query, { commands: commands !== undefined, recent, folded });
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
  const dismiss = () => token && setDismissed(token.start);

  // Floating, it may be in a dialog, whose Esc is taken before the field gets the key.
  useEscape(dismiss, anchor !== undefined && listOpen);

  // Read the folder when the list opens (the cached one shows meanwhile) and when the folder or provider changes.
  useEffect(() => {
    if (wantsSkills && rootId !== undefined) void loadSkills(rootId, model);
  }, [wantsSkills, rootId, model, loadSkills]);

  // A draft may already hold a skill (another thread's, or pasted), which needs the list too.
  useEffect(() => {
    if (hasSlash && rootId !== undefined) void loadSkills(rootId, model);
  }, [hasSlash, rootId, model, loadSkills]);

  // The same for the servers.
  useEffect(() => {
    if (wantsServers || hasAt) void loadServers();
  }, [wantsServers, hasAt, loadServers]);

  // Esc only closes the token it was pressed in.
  useEffect(() => {
    if (!token) setDismissed(null);
  }, [token === null]);

  // Another text: its caret is not known yet.
  useEffect(() => {
    setCaret(null);
    setTyping(null);
    onCover?.();
    closePreview();
  }, [textKey, onCover, closePreview]);

  // The list, a skill's content and whatever else is over the composer share its place.
  useEffect(() => {
    if (!wantsList) return;
    onCover?.();
    closePreview();
  }, [wantsList, onCover, closePreview]);

  // And the other way round: a skill's content takes that place from the list of a token still being typed.
  useEffect(() => {
    if (!preview) return;
    onCover?.();
    dismiss();
  }, [preview]);

  const onEdit = (value: string, at: number, byTyping: boolean) => {
    const open = typingAfterEdit(text, segments, value, at, byTyping);
    setTyping(open === null ? null : { key: textKey, text: value, at: open });
    setText(value);
    setCaret(at);
    setHeld(null);
    closePreview();
  };

  const onRemoveChip = (chip: Chip) => {
    const next = removeChip(text, chip);
    // The caret may end up right after another token: that must not open its list.
    setDismissed(tokenAt(next.text, next.caret)?.start ?? null);
    field.current?.focus();
    field.current?.placeCaret(next.caret);
    setText(next.text);
    setCaret(next.caret);
    closePreview();
  };

  /** What acts at once leaves no text behind: only its token is removed. */
  const dropToken = () => {
    if (!token) return;
    const pos = Math.min(caret ?? text.length, text.length);
    field.current?.focus();
    field.current?.placeCaret(token.start);
    setText(text.slice(0, token.start) + text.slice(pos));
    setCaret(token.start);
    setHeld(null);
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
    field.current?.focus();
    field.current?.placeCaret(at);
    setTyping(null);
    setText(next);
    setCaret(at);
    setHeld(null);
  };

  const selectItem = (item: SlashItem) => {
    if (itemOff(item)) return;
    if (item.kind === "command") {
      dropToken();
      commands?.run(item.id);
    } else if (item.kind === "settings") {
      dropToken();
      openSettings("mcp");
    } else insertName(item.name);
  };

  /** Enter or Tab on a row of the list: a title row folds, the others are picked. */
  const activateRow = (row: SlashRow) => {
    if (row.kind === "heading") toggleSection(row.section);
    else selectItem(row.item);
  };

  /** The keys the open list takes; whether it took this one. */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!listOpen || !token || e.nativeEvent.isComposing) return false;
    if (e.key === "Escape") {
      e.preventDefault();
      dismiss();
      return true;
    }
    if (listKeys && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      highlightRow((activeIndex + step + rows.length) % rows.length);
      return true;
    }
    if (listKeys && !e.shiftKey && (e.key === "Enter" || e.key === "Tab")) {
      e.preventDefault();
      const row = rows[activeIndex];
      if (row) activateRow(row);
      return true;
    }
    return false;
  };

  /** Opens the servers' list by typing its `@` at the caret, after a space where it needs one. */
  const mentionServer = () => {
    const pos = Math.min(caret ?? text.length, text.length);
    const typed = tokenAt(text, pos)?.mark === "@" ? "" : /\S$/.test(text.slice(0, pos)) ? " @" : "@";
    const next = text.slice(0, pos) + typed + text.slice(pos);
    const at = pos + typed.length;
    field.current?.focus();
    field.current?.placeCaret(at);
    setTyping({ key: textKey, text: next, at });
    setText(next);
    setCaret(at);
    setHeld(null);
    setDismissed(null);
  };

  return {
    skills,
    mentionServer,
    onKeyDown,
    closePreview,
    /** For a text that was set from outside, as when it is sent: nothing in it is being typed. */
    forgetTyping: () => setTyping(null),
    /** What `ComposerField` takes of it. */
    field: {
      segments,
      listOpen,
      openSkill: previewShown?.from === "chip" ? previewShown.name : null,
      onEdit,
      onCaret: setCaret,
      onFocus: () => setFocused(true),
      onBlur: () => setFocused(false),
      onToggleSkill: (name: string) => togglePreview(name, model, "chip"),
      onRemoveChip,
    },
    list: listOpen ? (
      <SkillPopover
        // The two lists are different ones: none scrolls or unfolds from where the other was.
        key={token?.mark}
        anchor={anchor}
        mark={wantsServers ? "@" : "/"}
        empty={
          !wantsServers
            ? commands
              ? "No commands or skills found"
              : "No skills found"
            : query
              ? "No servers found"
              : "No servers connected"
        }
        sections={sections}
        rows={rows}
        active={activeIndex}
        provider={providerOf(model)}
        onActive={highlightRow}
        onSelect={selectItem}
        onToggle={toggleSection}
        itemOff={itemOff}
      />
    ) : null,
    preview:
      previewShown && rootId !== undefined ? (
        <SkillPreview
          key={`${previewShown.from}:${previewShown.model}:${previewShown.name}`}
          anchor={anchor}
          rootId={rootId}
          model={previewShown.model}
          name={previewShown.name}
          onClose={closePreview}
        />
      ) : null,
  };
}
