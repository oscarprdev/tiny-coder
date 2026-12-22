/** What the markdown toolbar does to a text and its selection. No DOM: `MarkdownEditor` applies the result. */

export interface TextSelection {
  value: string;
  start: number;
  end: number;
}

/** Replaces `from..to` with `text`, then selects `start..end` of the new value. */
export interface TextEdit {
  from: number;
  to: number;
  text: string;
  start: number;
  end: number;
}

export type LineStyle = "heading" | "quote" | "bullets" | "numbers" | "tasks";

/** Any list marker, so changing the kind of a list replaces it. */
const LIST = /^(?:[-*+] (?:\[[ xX]\] )?|\d+[.)] )/;

const LINE_STYLES: Record<LineStyle, { has: RegExp; strip: RegExp; mark: (n: number) => string }> = {
  heading: { has: /^#{1,6} /, strip: /^#{1,6} /, mark: () => "### " },
  quote: { has: /^> ?/, strip: /^> ?/, mark: () => "> " },
  bullets: { has: /^[-*+] (?!\[[ xX]\] )/, strip: LIST, mark: () => "- " },
  numbers: { has: /^\d+[.)] /, strip: LIST, mark: (n) => `${n}. ` },
  tasks: { has: /^[-*+] \[[ xX]\] /, strip: LIST, mark: () => "- [ ] " },
};

/** Puts `mark` around the selection, or takes it away when it is already there. */
export function toggleWrap({ value, start, end }: TextSelection, mark: string): TextEdit {
  // Markdown ignores a mark with a space inside it: `**bold **`.
  while (start < end && /\s/.test(value.charAt(start))) start++;
  while (end > start && /\s/.test(value.charAt(end - 1))) end--;
  const n = mark.length;
  const inner = value.slice(start, end);
  if (start >= n && value.slice(start - n, start) === mark && value.slice(end, end + n) === mark) {
    return { from: start - n, to: end + n, text: inner, start: start - n, end: end - n };
  }
  if (inner.length > 2 * n && inner.startsWith(mark) && inner.endsWith(mark)) {
    return { from: start, to: end, text: inner.slice(n, -n), start, end: end - 2 * n };
  }
  return { from: start, to: end, text: mark + inner + mark, start: start + n, end: end + n };
}

/** Inline code, or a fenced block when the selection spans lines. */
export function toggleCode(selection: TextSelection): TextEdit {
  const { value, start, end } = selection;
  const inner = value.slice(start, end);
  if (!inner.includes("\n")) return toggleWrap(selection, "`");
  const before = start > 0 && value.charAt(start - 1) !== "\n" ? "\n```\n" : "```\n";
  const close = inner.endsWith("\n") ? "```" : "\n```";
  const after = end < value.length && value.charAt(end) !== "\n" ? "\n" : "";
  const from = start + before.length;
  return { from: start, to: end, text: before + inner + close + after, start: from, end: from + inner.length };
}

/** Marks every selected line, or clears the mark when they all have it. */
export function toggleLines({ value, start, end }: TextSelection, style: LineStyle): TextEdit {
  const { has, strip, mark } = LINE_STYLES[style];
  const from = start === 0 ? 0 : value.lastIndexOf("\n", start - 1) + 1;
  // A selection that ends at the start of a line does not include that line.
  const last = end > start && value.charAt(end - 1) === "\n" ? end - 1 : end;
  const next = value.indexOf("\n", last);
  const to = next === -1 ? value.length : next;

  const lines = value.slice(from, to).split("\n");
  // Blank lines between marked ones stay blank; a blank line on its own starts the list.
  const counts = (line: string) => lines.length === 1 || line.trim() !== "";
  const on = lines.filter(counts).every((line) => has.test(line.trimStart()));
  let n = 0;
  const text = lines
    .map((line) => {
      if (!counts(line)) return line;
      const rest = line.trimStart();
      const indent = line.slice(0, line.length - rest.length);
      return indent + (on ? "" : mark(++n)) + rest.replace(strip, "");
    })
    .join("\n");

  if (start !== end) return { from, to, text, start: from, end: from + text.length };
  const caret = Math.max(from, start + text.length - (to - from));
  return { from, to, text, start: caret, end: caret };
}

/** Makes the selection a link and leaves what is still missing selected. */
export function insertLink({ value, start, end }: TextSelection): TextEdit {
  const inner = value.slice(start, end);
  if (/^https?:\/\/\S+$/.test(inner)) {
    return { from: start, to: end, text: `[](${inner})`, start: start + 1, end: start + 1 };
  }
  const text = `[${inner}](url)`;
  if (!inner) return { from: start, to: end, text, start: start + 1, end: start + 1 };
  const url = start + inner.length + 3;
  return { from: start, to: end, text, start: url, end: url + 3 };
}
