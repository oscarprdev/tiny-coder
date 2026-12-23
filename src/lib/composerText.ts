/**
 * The composer's draft as what its field shows: text, and a chip per finished token.
 * The draft itself stays a plain string, and every offset here is an offset in it.
 */
import { tokenSpans, type Known, type TokenSpan } from "./skillTokens.ts";

/** A skill, or an MCP server. */
export interface Chip extends TokenSpan {
  kind: "chip";
}

export type Segment = { kind: "text"; text: string } | Chip;

/**
 * Whether the token is still being typed: the caret was left in it by typing, or right after
 * punctuation a longer name may go on with (`/vercel:` for `vercel:deploy`).
 */
function isOpen(text: string, span: TokenSpan, typingAt: number | null, known: Known) {
  if (typingAt === null || typingAt <= span.start) return false;
  if (typingAt <= span.end) return true;
  const typed = text.slice(span.start + 1, typingAt);
  return !/\s/.test(typed) && [...known[span.mark]].some((name) => name.startsWith(typed));
}

/** `typingAt` is where typing left the caret, or null when nothing is being typed. */
export function segmentText(text: string, known: Known, typingAt: number | null): Segment[] {
  const segments: Segment[] = [];
  let from = 0;
  for (const span of tokenSpans(text, known)) {
    if (isOpen(text, span, typingAt, known)) continue;
    if (span.start > from) segments.push({ kind: "text", text: text.slice(from, span.start) });
    segments.push({ kind: "chip", ...span });
    from = span.end;
  }
  if (from < text.length) segments.push({ kind: "text", text: text.slice(from) });
  return segments;
}

export const segmentsText = (segments: Segment[]) =>
  segments.map((s) => (s.kind === "chip" ? `${s.mark}${s.name}` : s.text)).join("");

export function sameSegments(a: Segment[], b: Segment[]): boolean {
  return (
    a.length === b.length &&
    a.every((segment, i) => {
      const other = b[i]!;
      if (segment.kind === "chip") return other.kind === "chip" && other.mark === segment.mark && other.name === segment.name;
      return other.kind === "text" && other.text === segment.text;
    })
  );
}

/**
 * Where typing left the caret after an edit, or null when the edit finished every token:
 * a paste, or one that only took away what followed a chip, which stays a chip.
 */
export function typingAfterEdit(
  previous: string,
  segments: Segment[],
  next: string,
  caret: number,
  typed: boolean,
): number | null {
  const keptChip = segments.some(
    (s) => s.kind === "chip" && s.end === caret && next.slice(0, s.end) === previous.slice(0, s.end),
  );
  return typed && !keptChip ? caret : null;
}

/** The text without that one token, nor the space it leaves behind, and where that leaves the caret. */
export function removeChip(text: string, { start, end }: Chip): { text: string; caret: number } {
  const after = text.slice(end);
  if (/^[ \t]/.test(after)) return { text: text.slice(0, start) + after.slice(1), caret: start };
  const before = text.slice(0, start).replace(/[ \t]$/, "");
  return { text: before + after, caret: before.length };
}

/** Which chips `[start, end)` of the draft takes, by their order in the field. */
export function chipsIn(segments: Segment[], start: number, end: number): number[] {
  const chips = segments.filter((s): s is Chip => s.kind === "chip");
  return chips.flatMap((chip, i) => (start < end && chip.start < end && chip.end > start ? [i] : []));
}

/** The chip the caret touches: before it going `back`, after it going `forward`. */
export function chipBeside(segments: Segment[], caret: number, direction: "back" | "forward"): Chip | null {
  const chip = segments.find(
    (s): s is Chip => s.kind === "chip" && (direction === "back" ? s.end : s.start) === caret,
  );
  return chip ?? null;
}
