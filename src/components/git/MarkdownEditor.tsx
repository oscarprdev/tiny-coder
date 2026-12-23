import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Bold, Code, Heading, Italic, Link2, List, ListOrdered, ListTodo, TextQuote } from "lucide-react";
import { insertLink, toggleCode, toggleLines, toggleWrap, type TextEdit, type TextSelection } from "../../lib/markdownEdit";
import { Markdown } from "../chat/Markdown";
import { FadeScroll } from "../ui/FadeScroll";
import { IconButton } from "../ui/IconButton";

interface Tool {
  label: string;
  icon: ReactNode;
  /** Pressed with ⌘ while the text has focus. */
  key?: string;
  edit: (selection: TextSelection) => TextEdit;
}

const TOOLS: Tool[] = [
  { label: "Heading", icon: <Heading size={14} />, edit: (s) => toggleLines(s, "heading") },
  { label: "Bold", icon: <Bold size={14} />, key: "b", edit: (s) => toggleWrap(s, "**") },
  { label: "Italic", icon: <Italic size={14} />, key: "i", edit: (s) => toggleWrap(s, "_") },
  { label: "Quote", icon: <TextQuote size={14} />, edit: (s) => toggleLines(s, "quote") },
  { label: "Code", icon: <Code size={14} />, key: "e", edit: toggleCode },
  { label: "Link", icon: <Link2 size={14} />, key: "k", edit: insertLink },
  { label: "Bulleted list", icon: <List size={14} />, edit: (s) => toggleLines(s, "bullets") },
  { label: "Numbered list", icon: <ListOrdered size={14} />, edit: (s) => toggleLines(s, "numbers") },
  { label: "Task list", icon: <ListTodo size={14} />, edit: (s) => toggleLines(s, "tasks") },
];

interface MarkdownEditorProps {
  /** Names the text field for screen readers. */
  label: string;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  /** The text's height in lines before it is resized. */
  rows?: number;
  /** Takes focus as it opens, with the caret after the text. */
  autoFocus?: boolean;
  onChange: (value: string) => void;
  /** Gets the keys the toolbar's shortcuts do not take. */
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
}

/** A markdown text field with a formatting toolbar and a preview. */
export function MarkdownEditor({
  label,
  value,
  placeholder,
  disabled,
  rows = 8,
  autoFocus,
  onChange,
  onKeyDown,
}: MarkdownEditorProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [preview, setPreview] = useState(false);

  useEffect(() => {
    const el = field.current;
    if (!autoFocus || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus]);

  const run = (tool: Tool) => {
    const el = field.current;
    if (!el || disabled) return;
    const edit = tool.edit({ value: el.value, start: el.selectionStart, end: el.selectionEnd });
    el.focus();
    el.setSelectionRange(edit.from, edit.to);
    // Deprecated, but the only way to change a field that ⌘Z can undo. It fires `input`, so `onChange` runs.
    const done = edit.text ? document.execCommand("insertText", false, edit.text) : document.execCommand("delete");
    if (!done) {
      el.setRangeText(edit.text, edit.from, edit.to);
      onChange(el.value);
    }
    el.setSelectionRange(edit.start, edit.end);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const plain = e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    const tool = plain ? TOOLS.find((t) => t.key === e.key.toLowerCase()) : undefined;
    if (!tool) return onKeyDown?.(e);
    e.preventDefault();
    // ⌘B is also the app's sidebar shortcut.
    e.stopPropagation();
    run(tool);
  };

  return (
    <div className="md-editor">
      <div className="md-editor-bar">
        <div className="scope-toggle" role="radiogroup" aria-label={`${label} view`}>
          <span className="scope-indicator" aria-hidden />
          {[false, true].map((on) => (
            <button
              key={String(on)}
              type="button"
              role="radio"
              aria-checked={preview === on}
              className={`scope-btn${preview === on ? " is-on" : ""}`}
              onClick={() => setPreview(on)}
            >
              {on ? "Preview" : "Write"}
            </button>
          ))}
        </div>
        {/* Pressing a button keeps the text's focus and selection. */}
        <div className="md-editor-tools" role="toolbar" aria-label="Formatting" onMouseDown={(e) => e.preventDefault()}>
          {TOOLS.map((tool) => (
            <IconButton
              key={tool.label}
              label={tool.label}
              shortcut={tool.key && `⌘${tool.key.toUpperCase()}`}
              size="sm"
              disabled={disabled || preview}
              onClick={() => run(tool)}
            >
              {tool.icon}
            </IconButton>
          ))}
        </div>
      </div>
      {/* Hidden, not unmounted, so its undo history survives a preview. */}
      <textarea
        ref={field}
        aria-label={label}
        rows={rows}
        hidden={preview}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKey}
      />
      {preview && (
        <FadeScroll padding={9} top={9} className="md-editor-preview">
          {value.trim() ? <Markdown text={value} /> : <span className="text-3">Nothing to preview</span>}
        </FadeScroll>
      )}
    </div>
  );
}
