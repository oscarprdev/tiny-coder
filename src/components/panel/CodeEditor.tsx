import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { findDefinition } from "../../lib/commands";
import {
  backspacePair,
  detectIndent,
  duplicateLines,
  type Edit,
  indent,
  moveLines,
  newLine,
  outdent,
  toggleComment,
  typeChar,
} from "../../lib/editorEdit";
import { readView } from "../../lib/editorViews";
import { escapeHtml, highlightToHtml } from "../../lib/highlight";
import type { Target } from "../../lib/navigate";
import { selectedLines } from "../../lib/selection";
import type { Definition } from "../../lib/types";
import { useScrollFade } from "../../lib/useScrollFade";
import { reportError, useToasts } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { onSelectionEnd, useSelectionTooltip } from "../chat/SelectionTooltip";
import { Menu, MenuItem } from "../ui/Menu";
import { EditorSelectionLayer, type SelectionFx } from "../ui/SelectionLayer";
import { createEditorView, type EditorController, type Point } from "./editorView";

/** The bottom padding of `.editor-input`: not content to scroll to. */
const INPUT_PADDING_BOTTOM = 30;

/** A longer file opens as plain text first and gets its colours right after. */
const PLAIN_FIRST_CHARS = 30_000;

/** Makes an edit through the browser's own commands, so undo keeps working. */
function applyEdit(el: HTMLTextAreaElement, edit: Edit) {
  el.setSelectionRange(edit.from, edit.to);
  if (edit.text) document.execCommand("insertText", false, edit.text);
  else if (edit.to > edit.from) document.execCommand("delete");
  el.setSelectionRange(edit.start, edit.end);
}

/** The keys a code editor answers itself; the rest stay the textarea's. */
function editKey(e: KeyboardEvent<HTMLTextAreaElement>, path: string) {
  const el = e.currentTarget;
  const value = el.value;
  const sel = { start: el.selectionStart, end: el.selectionEnd };
  const command = e.metaKey || e.ctrlKey;
  const plain = !command && !e.altKey;
  let edit: Edit | null = null;

  if (e.key === "Tab" && plain) {
    e.preventDefault();
    edit = e.shiftKey ? outdent(value, sel, detectIndent(value)) : indent(value, sel, detectIndent(value));
  } else if (e.key === "Enter" && plain) {
    e.preventDefault();
    edit = newLine(value, sel, detectIndent(value), path);
  } else if (e.key === "Backspace" && plain) {
    edit = backspacePair(value, sel);
  } else if (e.key === "/" && e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    edit = toggleComment(value, sel, path);
  } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && e.altKey && !command) {
    e.preventDefault();
    const step = e.key === "ArrowUp" ? -1 : 1;
    edit = e.shiftKey ? duplicateLines(value, sel, step) : moveLines(value, sel, step);
  } else if (e.key.length === 1 && !command) {
    // Option stays in: some keyboards type brackets with it.
    edit = typeChar(value, sel, e.key, path);
  }

  if (!edit) return;
  e.preventDefault();
  applyEdit(el, edit);
}

interface CodeEditorProps {
  /** The project or worktree the file is in. */
  rootId: string;
  path: string;
  value: string;
  readOnly?: boolean;
  /** Puts the caret on this 1-based line once, then calls `onJumped`. */
  jumpLine?: number | null;
  /** No line is asked for: the file comes back where it was left. */
  restore: boolean;
  /** Where the caret's position is written. */
  statusRef: RefObject<HTMLSpanElement | null>;
  onJumped?: () => void;
  onChange: (value: string) => void;
  onSave: () => void;
}

/**
 * A syntax-highlighted editor: a transparent <textarea> on top of a highlighted
 * <pre>. The textarea owns scrolling, caret and undo; the layers behind follow it.
 */
export function CodeEditor({ rootId, path, value, readOnly, jumpLine, restore, statusRef, onJumped, onChange, onSave }: CodeEditorProps) {
  const gutterPaneRef = useRef<HTMLDivElement>(null);
  const gutterRef = useRef<HTMLPreElement>(null);
  const highlightRef = useRef<HTMLPreElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lineBandRef = useRef<HTMLDivElement>(null);
  const lineNumberRef = useRef<HTMLDivElement>(null);
  const openBracketRef = useRef<HTMLDivElement>(null);
  const closeBracketRef = useRef<HTMLDivElement>(null);
  const linkRef = useRef<HTMLDivElement>(null);
  const controller = useRef<EditorController | null>(null);
  const tip = useSelectionTooltip();
  const selectionFx = useRef<SelectionFx>(null);
  /** The file and the last text the textarea handed out: any other `value` was put there from outside. */
  const typed = useRef({ rootId, path, text: value });
  // On the layers that show the text, not on the textarea, so its scrollbars never fade.
  const fade = `scroll-fade${useScrollFade(inputRef, INPUT_PADDING_BOTTOM, value) ? " has-more" : ""}`;

  // Highlighting can lag a frame behind typing on big files; the textarea never does.
  const deferred = useDeferredValue(value, value.length > PLAIN_FIRST_CHARS ? null : value);
  // Null only on the first render, so `value` is what it stands for.
  // A trailing newline keeps the last (possibly empty) line the same height in both layers.
  const html = useMemo(() => (deferred === null ? escapeHtml(value) : highlightToHtml(deferred, path)) + "\n", [deferred, path]);
  // The same object until the text changes, so nothing else rewrites the layer.
  const markup = useMemo(() => ({ __html: html }), [html]);
  const gutter = useMemo(() => {
    const count = value.split("\n").length;
    let text = "1";
    for (let i = 2; i <= count; i++) text += `\n${i}`;
    return text;
  }, [value]);

  const showTip = (x: number, y: number) => {
    const el = inputRef.current;
    const lines = el && selectedLines(el.value, el.selectionStart, el.selectionEnd);
    if (lines) {
      tip.show(x, y, { path, ...lines });
      selectionFx.current?.sweep();
    } else tip.hide();
  };

  // ---------- Go to definition ----------

  const [choices, setChoices] = useState<{ anchor: Point; results: Definition[] } | null>(null);
  const closeChoices = useCallback(() => setChoices(null), []);
  /** The latest request: an answer for an older one, or for a file left since, is dropped. */
  const request = useRef(0);
  useEffect(() => () => void (request.current += 1), []);

  const open = (result: Definition) => useUi.getState().selectFile(rootId, result.path, result.line);
  const notFound = () => useToasts.getState().show("No definition found");

  const goTo = async (target: Target | null, anchor: Point, line: number) => {
    const el = inputRef.current;
    const id = ++request.current;
    setChoices(null);
    // A package: its files are not the project's.
    if (!el || !target || target.external) return notFound();
    try {
      const { name, candidates } = target;
      const results = await findDefinition(rootId, { path, text: el.value, line, name, candidates });
      if (id !== request.current || useUi.getState().selectedFile[rootId] !== path) return;
      const [first] = results;
      if (!first) notFound();
      else if (results.length === 1) open(first);
      else setChoices({ anchor, results });
    } catch (e) {
      if (id === request.current) reportError(e);
    }
  };

  // ---------- What is drawn by hand ----------

  // The controller lives as long as the file is open, so it calls the latest of these.
  const handlers = useRef({ showTip, goTo });
  useLayoutEffect(() => {
    handlers.current = { showTip, goTo };
  });

  useLayoutEffect(() => {
    const input = inputRef.current;
    const text = highlightRef.current;
    const numbers = gutterRef.current;
    const gutterPane = gutterPaneRef.current;
    const lineBand = lineBandRef.current;
    const lineNumber = lineNumberRef.current;
    const openBracket = openBracketRef.current;
    const closeBracket = closeBracketRef.current;
    const link = linkRef.current;
    if (!input || !text || !numbers || !gutterPane || !lineBand || !lineNumber || !openBracket || !closeBracket || !link) return;
    const made = createEditorView({
      rootId,
      path,
      input,
      text,
      gutter: numbers,
      gutterPane,
      lineBand,
      lineNumber,
      openBracket,
      closeBracket,
      link,
      status: () => statusRef.current,
      onSelected: (x, y) => handlers.current.showTip(x, y),
      onDefinition: (target, at, line) => void handlers.current.goTo(target, at, line),
    });
    controller.current = made;
    if (restore) made.restore(readView(rootId, path));
    made.schedule();
    return () => {
      made.destroy();
      controller.current = null;
    };
    // `restore` only matters as the file opens.
  }, [rootId, path, statusRef]);

  // Text replaced from outside (a re-read, Discard) leaves the caret at the end: put it back
  // before the next paint remembers that. A layout effect, so a pending jump still wins.
  useLayoutEffect(() => {
    const last = typed.current;
    const sameFile = last.rootId === rootId && last.path === path;
    if (sameFile && last.text === value) return;
    typed.current = { rootId, path, text: value };
    // Another file is restored as it opens, above.
    if (sameFile) controller.current?.restore(readView(rootId, path));
  }, [rootId, path, value]);

  useLayoutEffect(() => controller.current?.schedule(), [html]);

  // Jump to a line (search, a definition, Back) once the content is in.
  useEffect(() => {
    if (!jumpLine || !controller.current) return;
    controller.current.jump(jumpLine);
    onJumped?.();
  }, [jumpLine, path, value, onJumped]);

  return (
    <div className="editor">
      <div className={`editor-gutter-pane ${fade}`} ref={gutterPaneRef} aria-hidden>
        <pre className="editor-gutter" ref={gutterRef}>
          {gutter}
        </pre>
        <div className="editor-line-number" ref={lineNumberRef} hidden />
      </div>
      <div className="editor-code">
        {/* Under everything: the current line, the brackets and the link. */}
        <div className={`editor-marks ${fade}`} aria-hidden>
          <div className="editor-current-line" ref={lineBandRef} hidden />
          <div className="editor-bracket" ref={openBracketRef} hidden />
          <div className="editor-bracket" ref={closeBracketRef} hidden />
          <div className="editor-link" ref={linkRef} hidden />
        </div>
        {/* Before the text, so the selection sits under it. */}
        <EditorSelectionLayer ref={selectionFx} inputRef={inputRef} textRef={highlightRef} html={html} className={fade} />
        <pre className={`editor-highlight ${fade}`} ref={highlightRef} aria-hidden dangerouslySetInnerHTML={markup} />
        <textarea
          ref={inputRef}
          className="editor-input"
          aria-label={`Contents of ${path}`}
          value={value}
          readOnly={readOnly}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="off"
          onChange={(e) => {
            typed.current.text = e.target.value;
            onChange(e.target.value);
          }}
          onMouseDown={(e) => {
            if (e.metaKey && e.button === 0) {
              // Follows what is there instead of selecting.
              e.preventDefault();
              tip.hide();
              controller.current?.definitionAtPoint({ x: e.clientX, y: e.clientY });
            } else onSelectionEnd(e, showTip);
          }}
          onKeyDown={(e) => {
            if (e.metaKey && e.key.toLowerCase() === "s") {
              e.preventDefault();
              onSave();
            } else if (e.key === "F12") {
              e.preventDefault();
              controller.current?.definitionAtCaret();
            } else if (!readOnly && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              // 229: WebKit's Enter that only ends a composition.
              editKey(e, path);
            }
          }}
        />
      </div>
      {tip.element}
      {choices && (
        <Menu anchor={choices.anchor} width={320} onClose={closeChoices}>
          {choices.results.map((result) => (
            <MenuItem
              key={`${result.path}:${result.line}`}
              label={`${result.path}:${result.line}`}
              onSelect={() => {
                closeChoices();
                open(result);
              }}
            />
          ))}
        </Menu>
      )}
    </div>
  );
}
