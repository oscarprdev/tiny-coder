import { useDeferredValue, useMemo, useRef } from "react";
import { highlightToHtml } from "../../lib/highlight";

interface CodeEditorProps {
  path: string;
  value: string;
  readOnly?: boolean;
  onChange: (value: string) => void;
  onSave: () => void;
}

/**
 * A syntax-highlighted editor: a transparent <textarea> on top of a highlighted
 * <pre>. The textarea owns scrolling, caret and undo; the layers behind follow it.
 */
export function CodeEditor({ path, value, readOnly, onChange, onSave }: CodeEditorProps) {
  const gutterRef = useRef<HTMLPreElement>(null);
  const highlightRef = useRef<HTMLPreElement>(null);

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

  return (
    <div className="editor">
      <pre className="editor-gutter" ref={gutterRef} aria-hidden>
        {gutter}
      </pre>
      <div className="editor-code">
        <pre className="editor-highlight" ref={highlightRef} aria-hidden dangerouslySetInnerHTML={{ __html: html }} />
        <textarea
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
    </div>
  );
}
