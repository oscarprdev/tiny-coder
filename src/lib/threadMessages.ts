import type { Message } from "./types";

/**
 * Puts what a turn saved where its copies are. Not at the end: a message run in parallel may have
 * been added below since. Null when it has none in the list.
 */
export function replaceInPlace(messages: Message[], isCopy: (message: Message) => boolean, saved: Message[]): Message[] | null {
  const at = messages.findIndex(isCopy);
  if (at < 0) return null;
  return [...messages.slice(0, at), ...saved, ...messages.slice(at).filter((m) => !isCopy(m))];
}

/**
 * The saved messages, read again, without losing what a parallel run has that they don't: its
 * message, not saved yet, or its reply, saved since they were read.
 */
export function mergeSaved(saved: Message[], shown: Message[]): Message[] {
  let merged = saved;
  for (const run of new Set(shown.flatMap((m) => m.run ?? []))) {
    const isCopy = (m: Message) => m.run === run;
    const known = shown.filter(isCopy);
    if (known.length > saved.filter(isCopy).length) merged = replaceInPlace(merged, isCopy, known) ?? [...merged, ...known];
  }
  return merged;
}
