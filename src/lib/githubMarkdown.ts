/** Code, which stays as it is; then a comment; then a tag GitHub renders. */
const PARTS = new RegExp(
  [
    // A fenced block, quoted or not, up to its closing fence or the end of the text; or inline code.
    "(^[ \\t]*(?:>[ \\t]*)*(`{3,}|~{3,})[^\\n]*\\n(?:[\\s\\S]*?^[ \\t]*(?:>[ \\t]*)*\\2[`~]*[ \\t]*$|[\\s\\S]*)|`[^`\\n]+`)",
    // One that is never closed only hides what follows when it starts a line.
    "<!--[\\s\\S]*?-->|^<!--[\\s\\S]*",
    "<(/?)(a|b|blockquote|br|center|code|dd|del|details|div|dl|dt|em|font|g-emoji|h[1-6]|hr|i|img|ins|kbd|li|ol|p|picture|pre|s|samp|small|source|span|strike|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|tr|tt|u|ul)(\\s[^<>]*|/)?>",
  ].join("|"),
  // Tags are lowercase: in capitals they are more often a type, as in `Vec<S>`.
  "gm",
);

/** Tags that start or end a paragraph. */
const BLOCK = /^(blockquote|center|details|div|dl|h[1-6]|ol|p|pre|summary|table|ul)$/;

function attribute(attributes: string, name: string): string {
  const found = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attributes);
  return found?.[1] ?? found?.[2] ?? "";
}

/**
 * GitHub's markdown without the HTML in it, which `Markdown` would show as text (it renders none).
 * Bots write a lot of it. Links and images keep what they say, and code is left alone.
 */
export function plainMarkdown(text: string): string {
  /** Where each open `<a>` goes; empty for one that goes nowhere. */
  const links: string[] = [];
  return text
    .replace(PARTS, (whole: string, code?: string, _fence?: string, slash?: string, name?: string, attributes?: string) => {
      if (code) return whole;
      if (!name) return "";
      if (name === "a") {
        if (slash) {
          const href = links.pop();
          return href ? `](${href})` : "";
        }
        const href = attribute(attributes ?? "", "href");
        links.push(href);
        return href ? "[" : "";
      }
      if (name === "img") return attribute(attributes ?? "", "alt");
      if (name === "br" || name === "tr") return "\n";
      if (name === "td" || name === "th") return slash ? " " : "";
      if (name === "li") return slash ? "" : "\n- ";
      if (name === "hr") return "\n\n---\n\n";
      return BLOCK.test(name) ? "\n\n" : "";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
