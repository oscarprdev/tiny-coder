import { useDeferredValue, useEffect, useMemo, useRef } from "react";
import { highlightToHtml } from "../../lib/highlight";
import { selectedLines } from "../../lib/selection";
import { onSelectionEnd, useSelectionTooltip } from "../chat/SelectionTooltip";

const LINE_HEIGHT = 20;

interface CodeEditorProps {
  path: string;
  value: string;
  readOnly?: boolean;
  /** Scrolls to and selects this 1-based line once, then calls `onJumped`. */
  jumpLine?: number | null;
  onJumped?: () => void;
  onChange: (value: string) => void;
  onSave: () => void;
}

/**
 * A syntax-highlighted editor: a transparent <textarea> on top of a highlighted
 * <pre>. The textarea owns scrolling, caret and undo; the layers behind follow it.
 */
export function CodeEditor({ path, value, readOnly, jumpLine, onJumped, onChange, onSave }: CodeEditorProps) {
  const gutterRef = useRef<HTMLPreElement>(null);
  const highlightRef = useRef<HTMLPreElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const tip = useSelectionTooltip();

  // Highlighting can lag a frame behind typing on big files; the textarea never does.
  const deferred = useDeferredValue(value);
  // A trailing newline keeps the last (possibly empty) line the same height in both layers.
  const html = useMemo(() => highlightToHtml(deferred, path) + "\n", [deferred, path]);
  const gutter = useMemo(() => {
    const count = value.split("\n").length;
    let text = "1";
    for (let i = 2; i <= count; i++) text += `\n${i}`;
    return text;
  }, [value]);

  const syncScroll = (el: HTMLTextAreaElement) => {
    if (gutterRef.current) gutterRef.current.scrollTop = el.scrollTop;
    if (highlightRef.current) {
      highlightRef.current.scrollTop = el.scrollTop;
      highlightRef.current.scrollLeft = el.scrollLeft;
    }
  };

  // Jump to a line (from search) once the content is in.
  useEffect(() => {
    const el = inputRef.current;
    if (!jumpLine || !el) return;
    const lines = value.split("\n");
    const target = Math.min(Math.max(1, jumpLine), lines.length);
    let start = 0;
    for (let i = 0; i < target - 1; i++) start += lines[i]!.length + 1;
    const end = start + (lines[target - 1]?.length ?? 0);
    el.focus({ preventScroll: true });
    el.setSelectionRange(start, end);
    el.scrollTop = Math.max(0, (target - 1) * LINE_HEIGHT - el.clientHeight / 3);
    syncScroll(el);
    onJumped?.();
  }, [jumpLine, path, value, onJumped]);

  return (
    <div className="editor">
      <pre className="editor-gutter" ref={gutterRef} aria-hidden>
        {gutter}
      </pre>
      <div className="editor-code">
        <pre className="editor-highlight" ref={highlightRef} aria-hidden dangerouslySetInnerHTML={{ __html: html }} />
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
          onChange={(e) => onChange(e.target.value)}
          onScroll={(e) => syncScroll(e.currentTarget)}
          onMouseDown={(e) =>
            onSelectionEnd(e, (x, y) => {
              const el = inputRef.current;
              const lines = el && selectedLines(el.value, el.selectionStart, el.selectionEnd);
              if (lines) tip.show(x, y, { path, ...lines });
              else tip.hide();
            })
          }
          onKeyDown={(e) => {
            if (e.metaKey && e.key.toLowerCase() === "s") {
              e.preventDefault();
              onSave();
            } else if (e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey && !readOnly) {
              // Insert spaces and keep the browser's undo stack intact.
              e.preventDefault();
              document.execCommand("insertText", false, "  ");
            }
          }}
        />
      </div>
      {tip.element}
    </div>
  );
}
