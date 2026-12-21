import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { highlightTagToHtml } from "../../lib/highlight";

const REMARK_PLUGINS = [remarkGfm];

const components: Components = {
  code({ className, children }) {
    const text = String(children);
    const tag = /language-([\w+-]+)/.exec(className ?? "")?.[1];
    // Inline code has no fence tag and no line break.
    if (!tag && !text.includes("\n")) return <code className="md-code">{children}</code>;
    return <code className="hljs" dangerouslySetInnerHTML={{ __html: highlightTagToHtml(text.replace(/\n$/, ""), tag ?? "") }} />;
  },
  // A click must never navigate the app's own webview away; the address stays in the tooltip.
  a: ({ href, children }) => (
    <span className="md-link" title={href}>
      {children}
    </span>
  ),
  img: ({ alt }) => <span className="text-3">{alt}</span>,
};

/** An assistant reply as markdown: headings, lists, tables, inline code and highlighted code blocks. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
