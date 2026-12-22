// What the search field of Settings finds.

export interface Searchable {
  label: string;
  /** Other words for what the page holds. */
  keywords: string[];
}

export interface SearchHit<T> {
  page: T;
  /** The keyword that found it, or the first of them; null when its name did. */
  hint: string | null;
}

/** Whether a word of the text starts with it: "ai" is not in "email". */
const startsWord = (text: string, word: string) => ` ${text}`.includes(` ${word}`);

/**
 * The pages that have every word of the query: first those whose name starts with it, then those
 * with it in their name, then those found by a keyword. Without a query, all of them in order.
 */
export function searchPages<T extends Searchable>(pages: T[], query: string): SearchHit<T>[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const [first] = words;
  if (first === undefined) return pages.map((page) => ({ page, hint: null }));

  const starting: SearchHit<T>[] = [];
  const named: SearchHit<T>[] = [];
  const hinted: SearchHit<T>[] = [];
  for (const page of pages) {
    const name = page.label.toLowerCase();
    const keywordWith = (...some: string[]) =>
      page.keywords.find((keyword) => some.every((word) => startsWord(keyword.toLowerCase(), word)));
    // A keyword for each word its name does not have.
    const rest = words.filter((word) => !name.includes(word));
    const each = rest.map((word) => keywordWith(word));
    // The one with all of them says more: "toggle files" is not "Toggle sidebar".
    const hint = keywordWith(...rest) ?? each[0];
    if (rest.length === 0) (name.startsWith(first) ? starting : named).push({ page, hint: null });
    else if (hint !== undefined && !each.includes(undefined)) hinted.push({ page, hint });
  }
  return [...starting, ...named, ...hinted];
}
