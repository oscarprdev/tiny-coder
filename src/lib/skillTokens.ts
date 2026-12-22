/**
 * The `/name` tokens of a message that name a known skill. Mirrors `mentioned` in
 * `services/skills.rs`: whitespace or the start before, and after it the end, whitespace or
 * sentence punctuation. Paths and unknown commands are not skills.
 */
function skillSpans(text: string, known: Set<string>) {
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

/** The known skills written in the text, each once, in the order they first appear. */
export function skillNames(text: string, known: { name: string }[]): string[] {
  return [...new Set(skillSpans(text, new Set(known.map((s) => s.name))).map((s) => s.name))];
}

/** The text without that skill's tokens, nor the space each one leaves behind. */
export function removeSkill(text: string, name: string): string {
  // From the end, so the spans still to cut stay where they are.
  return skillSpans(text, new Set([name])).reduceRight((out, { start, end }) => {
    const after = out.slice(end);
    if (/^[ \t]/.test(after)) return out.slice(0, start) + after.slice(1);
    return out.slice(0, start).replace(/[ \t]$/, "") + after;
  }, text);
}
