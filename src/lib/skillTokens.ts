/**
 * The `/name` tokens of a message that name a known skill. Mirrors `mentioned` in
 * `services/skills.rs`: whitespace or the start before, and after it the end, whitespace or
 * sentence punctuation. Paths and unknown commands are not skills.
 */
export function skillSpans(text: string, known: Set<string>) {
  const spans: { name: string; start: number; end: number }[] = [];
  for (const match of text.matchAll(/(^|\s)\/(\S+)/g)) {
    let name = match[2]!;
    while (!known.has(name) && /[.,;:!?)]$/.test(name)) name = name.slice(0, -1);
    if (!known.has(name)) continue;
    const start = match.index + match[1]!.length;
    spans.push({ name, start, end: start + 1 + name.length });
  }
  return spans;
}
