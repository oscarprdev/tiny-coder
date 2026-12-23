/** What a token starts with: `/` names a skill or a command, `@` an MCP server. */
export type Mark = "/" | "@";

/** The names a token can have, by its mark. */
export type Known = Record<Mark, Set<string>>;

export interface TokenSpan {
  mark: Mark;
  name: string;
  start: number;
  end: number;
}

/**
 * The `/name` and `@name` tokens of a message that name something known, in order. Mirrors
 * `mentioned` in `services/skills.rs`: whitespace or the start before, and after it the end,
 * whitespace or sentence punctuation. Paths, emails and unknown names are not tokens.
 */
export function tokenSpans(text: string, known: Known): TokenSpan[] {
  const spans: TokenSpan[] = [];
  for (const match of text.matchAll(/(^|\s)([/@])(\S+)/g)) {
    const mark = match[2] as Mark;
    const names = known[mark];
    let name = match[3]!;
    while (!names.has(name) && /[.,;:!?)]$/.test(name)) name = name.slice(0, -1);
    if (!names.has(name)) continue;
    const start = match.index + match[1]!.length;
    spans.push({ mark, name, start, end: start + 1 + name.length });
  }
  return spans;
}

/** The token being typed at the caret: its mark at the start or after whitespace, up to the caret. */
export function tokenAt(text: string, caret: number): { mark: Mark; start: number; query: string } | null {
  const match = /(^|\s)([/@])(\S*)$/.exec(text.slice(0, caret));
  if (!match) return null;
  return { mark: match[2] as Mark, start: match.index + match[1]!.length, query: match[3]! };
}
