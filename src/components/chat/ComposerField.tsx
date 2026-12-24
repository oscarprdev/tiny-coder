import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { chipBeside, chipsIn, sameSegments, segmentsText, type Chip, type Segment } from "../../lib/composerText";
import { CHIP_ATTRIBUTE, offsetAt, positionAt, readField } from "../../lib/fieldDom";
import { useFonts } from "../../store/fonts";
import { ComposerSelectionLayer } from "./ComposerSelectionLayer";
import { ServerChip, SkillChip } from "./ReferenceChip";
import { onSelectionEnd } from "./SelectionTooltip";

/** Height of the field with one line of text; taller content means the text outgrew its row. */
const ONE_LINE_HEIGHT = 30;
/** Edits that bring text in whole, so no token in it is still being typed. */
const NOT_TYPED = new Set(["insertFromPaste", "insertFromDrop", "insertReplacementText", "insertFromYank", "historyUndo", "historyRedo"]);

/** A selection as offsets in the draft. */
interface Span {
  start: number;
  end: number;
}

/** The element a chip is drawn into; the editable text holds it as one piece. */
interface Host {
  element: HTMLElement;
  /** As written: `/name` or `@name`. */
  token: string;
  key: number;
}

export interface ComposerFieldHandle {
  /** Focuses the field with the caret where it last was. */
  focus: () => void;
  /** Where the caret goes once the next value is on screen. */
  placeCaret: (at: number) => void;
  /**
   * Focuses the field and puts `text` in place of all it holds, as if typed, so ⌘Z brings the old
   * back. False when the browser wouldn't.
   */
  replace: (text: string) => boolean;
}

interface ComposerFieldProps {
  ref: Ref<ComposerFieldHandle>;
  /** The draft: its text, and a chip per finished token. */
  segments: Segment[];
  placeholder: string;
  /** Its accessible name. */
  label?: string;
  invalid?: boolean;
  autoFocus?: boolean;
  listOpen: boolean;
  /** The skill whose content is showing by the composer. */
  openSkill: string | null;
  stacked: boolean;
  /** `typed`: by the keyboard, so the token at the caret may not be finished. */
  onEdit: (value: string, caret: number, typed: boolean) => void;
  onCaret: (caret: number) => void;
  /** Keys it does not prevent keep what they do in the field. */
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
  onFocus: () => void;
  onBlur: () => void;
  onToggleSkill: (name: string) => void;
  onRemoveChip: (chip: Chip) => void;
  /** The text takes more than one line while the composer is one row. */
  onOutgrow?: () => void;
}

function readSelection(el: HTMLElement): Span | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const start = offsetAt(el, range.startContainer, range.startOffset);
  const end = offsetAt(el, range.endContainer, range.endOffset);
  return start === null || end === null ? null : { start, end };
}

function select(el: HTMLElement, { start, end }: Span) {
  const from = positionAt(el, start);
  const to = positionAt(el, end);
  window.getSelection()?.setBaseAndExtent(from.node as Node, from.offset, to.node as Node, to.offset);
}

function toNode(segment: Segment): Node {
  if (segment.kind === "text") return document.createTextNode(segment.text);
  const host = document.createElement("span");
  host.contentEditable = "false";
  host.setAttribute(CHIP_ATTRIBUTE, segment.mark + segment.name);
  return host;
}

/**
 * The composer's text: a plain string shown in a `contenteditable` where each finished token
 * is a chip. React never renders what is inside: the DOM is built here and only rebuilt
 * when it no longer matches the segments, so typing, IME composition and native editing are
 * left to the browser.
 */
export function ComposerField({
  ref,
  segments,
  placeholder,
  label = "Message",
  invalid,
  autoFocus,
  listOpen,
  openSkill,
  stacked,
  onEdit,
  onCaret,
  onKeyDown,
  onFocus,
  onBlur,
  onToggleSkill,
  onRemoveChip,
  onOutgrow,
}: ComposerFieldProps) {
  const fieldRef = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const byPointer = useRef(false);
  /** The selection to come back to on focus. */
  const saved = useRef<Span | null>(null);
  const pending = useRef<number | null>(null);
  /** Bumped to check the DOM again when the segments did not change. */
  const [sync, setSync] = useState(0);
  const [hosts, setHosts] = useState<Host[]>([]);
  const keys = useRef({ next: 0, of: new WeakMap<HTMLElement, number>() });
  const value = segmentsText(segments);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => fieldRef.current?.focus(),
      placeCaret: (at) => {
        pending.current = at;
        setSync((n) => n + 1);
      },
      replace: (text) => {
        const el = fieldRef.current;
        if (!el) return false;
        el.focus({ preventScroll: true });
        window.getSelection()?.selectAllChildren(el);
        if (!text) return document.execCommand("delete");
        // Break by break: WebKit makes a block of each line of a longer text, which is not read as one.
        return text.split("\n").every((line, i) => {
          const broken = i === 0 || document.execCommand("insertLineBreak");
          return broken && (line === "" || document.execCommand("insertText", false, line));
        });
      },
    }),
    [],
  );

  useLayoutEffect(() => {
    const el = fieldRef.current;
    if (!el || composing.current) return;
    const shown = readField(el);
    const rebuild = !sameSegments(shown, segments);
    const asked = pending.current === null ? null : { start: pending.current, end: pending.current };
    pending.current = null;
    let selection = asked;

    if (rebuild) {
      // Only the chips changed: the selection stays. Another text: the caret goes to the end.
      if (segmentsText(shown) === value) selection ??= readSelection(el) ?? saved.current;
      selection ??= { start: value.length, end: value.length };
      const scroll = el.scrollTop;
      el.replaceChildren(...segments.map(toNode));
      // The browser draws a last line break only with one more after it.
      if (value.endsWith("\n")) el.append(document.createElement("br"));
      el.scrollTop = selection.start === value.length ? el.scrollHeight : scroll;
    }
    // Gives the caret somewhere to go after a last chip; editing may have taken it away.
    if (el.lastChild instanceof Element && el.lastChild.hasAttribute(CHIP_ATTRIBUTE)) {
      el.append(document.createElement("br"));
    }

    if (selection) {
      saved.current = selection;
      // Selecting in an unfocused field would take the focus.
      if (document.activeElement === el) select(el, selection);
    }

    const found = [...el.querySelectorAll<HTMLElement>(`[${CHIP_ATTRIBUTE}]`)].map((element) => {
      let key = keys.current.of.get(element);
      if (key === undefined) keys.current.of.set(element, (key = keys.current.next++));
      return { element, token: element.getAttribute(CHIP_ATTRIBUTE)!, key };
    });
    setHosts((list) =>
      list.length === found.length && list.every((host, i) => host.element === found[i]!.element) ? list : found,
    );
  }, [segments, sync]);

  // After the text is drawn, so the caret can go to its end.
  useLayoutEffect(() => {
    if (autoFocus) fieldRef.current?.focus();
  }, []);

  // A wider font can wrap the same text.
  const font = useFonts((s) => s.overrides.interface);
  // After the chips are drawn, since they take room too.
  useLayoutEffect(() => {
    const el = fieldRef.current;
    if (el && value && !stacked && el.scrollHeight > ONE_LINE_HEIGHT) onOutgrow?.();
  }, [value, stacked, hosts, font]);

  const report = useRef(onCaret);
  useEffect(() => {
    report.current = onCaret;
  });

  useEffect(() => {
    const onSelectionChange = () => {
      const el = fieldRef.current;
      if (!el || document.activeElement !== el) return;
      const selection = readSelection(el);
      if (!selection) return;
      saved.current = selection;
      report.current(selection.start);
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, []);

  const emit = (typed: boolean) => {
    const el = fieldRef.current;
    if (!el) return;
    const next = segmentsText(readField(el));
    saved.current = readSelection(el);
    onEdit(next, saved.current?.start ?? next.length, typed);
  };

  /** Arrows step over a chip, and Backspace or Delete next to one takes all of it. */
  const crossChip = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = fieldRef.current;
    if (!el || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const arrow = e.key === "ArrowLeft" || e.key === "ArrowRight";
    if (!arrow && e.key !== "Backspace" && e.key !== "Delete") return;
    const selection = readSelection(el);
    if (!selection || selection.start !== selection.end) return;
    const back = e.key === "ArrowLeft" || e.key === "Backspace";
    const chip = chipBeside(segments, selection.start, back ? "back" : "forward");
    if (!chip) return;
    e.preventDefault();
    if (arrow) {
      const at = back ? chip.start : chip.end;
      select(el, { start: at, end: at });
      return;
    }
    pending.current = chip.start;
    onEdit(value.slice(0, chip.start) + value.slice(chip.end), chip.start, false);
  };

  /** A copied chip is its token, whatever is drawn in it. */
  const copy = (e: ClipboardEvent<HTMLDivElement>, cut: boolean) => {
    const el = fieldRef.current;
    const selection = el && readSelection(el);
    if (!selection) return;
    const { start, end } = selection;
    if (chipsIn(segments, start, end).length === 0) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", value.slice(start, end));
    // Deleted by the browser, so it can be undone.
    if (cut) document.execCommand("delete");
  };

  const remove = (host: Host) => {
    const el = fieldRef.current;
    const at = el && offsetAt(el, host.element, 0);
    const chip = at === null ? null : chipBeside(segments, at, "forward");
    if (chip) onRemoveChip(chip);
  };

  return (
    <>
      {/* The drawn selection lies over the field: nothing is added inside it. */}
      <div className="composer-text">
        <div
          ref={fieldRef}
          className="composer-field"
          role="textbox"
          aria-multiline="true"
          aria-label={label}
          aria-invalid={invalid || undefined}
          aria-placeholder={placeholder}
          aria-expanded={listOpen}
          aria-haspopup="listbox"
          contentEditable="plaintext-only"
          suppressContentEditableWarning
          data-placeholder={placeholder}
          data-empty={value === ""}
          onInput={(e) => emit(!NOT_TYPED.has((e.nativeEvent as InputEvent).inputType))}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
            setSync((n) => n + 1);
            emit(true);
          }}
          onMouseDown={(e) => onSelectionEnd(e)}
          onPointerDown={() => {
            byPointer.current = true;
          }}
          onPointerUp={() => {
            byPointer.current = false;
          }}
          onFocus={(e) => {
            // A click puts the caret where it lands; any other focus brings it back.
            if (!byPointer.current) {
              const end = value.length;
              select(e.currentTarget, saved.current ?? { start: end, end });
            }
            byPointer.current = false;
            onFocus();
          }}
          onBlur={() => {
            // A drag released outside the field never sends it the pointer up.
            byPointer.current = false;
            onBlur();
          }}
          onKeyDown={(e) => {
            onKeyDown(e);
            if (!e.defaultPrevented && !e.nativeEvent.isComposing) crossChip(e);
          }}
          onCopy={(e) => copy(e, false)}
          onCut={(e) => copy(e, true)}
        />
        <ComposerSelectionLayer fieldRef={fieldRef} />
      </div>
      {hosts.map((host) => {
        const name = host.token.slice(1);
        return createPortal(
          host.token.startsWith("@") ? (
            <ServerChip id={name} onRemove={() => remove(host)} />
          ) : (
            <SkillChip
              name={name}
              open={name === openSkill}
              onToggle={() => onToggleSkill(name)}
              onRemove={() => remove(host)}
            />
          ),
          host.element,
          String(host.key),
        );
      })}
    </>
  );
}
