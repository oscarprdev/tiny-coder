import { isValidElement, memo, useRef, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { highlightTagToHtml } from "../../lib/highlight";
import { questionsAsMarkdown, withoutOpenQuestion } from "../../lib/questions";
import { blinkBlock } from "../../lib/selectionPainter";
import { CopyButton } from "./CopyButton";
import { InlineCode, InLink } from "./InlineCode";
import { Link } from "./Link";

const REMARK_PLUGINS = [remarkGfm];

// The default sanitizer blanks hrefs like `file.ts:42`. Links never become real anchors here:
// `Link` only opens http(s) URLs and files of the open folder.
const keepUrl = (url: string) => url;

/** A fenced block, with Copy at its top right: outside the `pre`, so it stays as long lines scroll. */
function CodeBlock({ children }: { children?: ReactNode }) {
  const code = isValidElement<{ children?: ReactNode }>(children) ? children.props.children : children;
  const block = useRef<HTMLPreElement>(null);
  return (
    <div className="md-block">
      <pre ref={block}>{children}</pre>
      <div className="md-block-copy">
        <CopyButton text={String(code ?? "").replace(/\n$/, "")} label="Copy code" onCopied={() => blinkBlock(block.current)} />
      </div>
    </div>
  );
}

const components: Components = {
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  code({ className, children }) {
    const text = String(children);
    const tag = /language-([\w+-]+)/.exec(className ?? "")?.[1];
    // Inline code has no fence tag and no line break.
    if (!tag && !text.includes("\n")) return <InlineCode text={text}>{children}</InlineCode>;
    return <code className="hljs" dangerouslySetInnerHTML={{ __html: highlightTagToHtml(text.replace(/\n$/, ""), tag ?? "") }} />;
  },
  // A click must never navigate the app's own webview away; hovering explains where it goes.
  a: ({ href, children }) => (
    <InLink value={true}>
      <Link href={href}>{children}</Link>
    </InLink>
  ),
  img: ({ alt }) => <span className="text-3">{alt}</span>,
};

/** An assistant reply as markdown: headings, lists, tables, inline code and highlighted code blocks. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components} urlTransform={keepUrl}>
        {questionsAsMarkdown(text)}
      </ReactMarkdown>
    </div>
  );
});

/** A line that can only start a new block: not indented, not a list item, a quote or a table row. */
const STARTS_BLOCK = /^[^\s\-*+>|\d]/;

/**
 * Cuts a reply that is still being written into the blocks that are complete and the one that
 * grows. The cut is the last blank line outside a code fence with a new block after it.
 */
function splitDraft(text: string): [done: string, growing: string] {
  let fence: string | null = null;
  let afterBlank = false;
  let cut = 0;
  let offset = 0;
  for (const line of text.split("\n")) {
    if (fence === null && afterBlank && STARTS_BLOCK.test(line)) cut = offset;
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark && fence === null) fence = mark;
    else if (mark === fence) fence = null;
    afterBlank = line.trim() === "";
    offset += line.length + 1;
  }
  return [text.slice(0, cut), text.slice(cut)];
}

/** A reply while it is written: only the block that grows is parsed again with every word. */
export function StreamingMarkdown({ text }: { text: string }) {
  const [done, growing] = splitDraft(text);
  return (
    <div className="md-stream">
      {done && <Markdown text={done} />}
      <Markdown text={withoutOpenQuestion(growing)} />
    </div>
  );
}
