import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { highlightTagToHtml } from "../../lib/highlight";
import { Link } from "./Link";

const REMARK_PLUGINS = [remarkGfm];

// The default sanitizer blanks hrefs like `file.ts:42`. Links never become real anchors here:
// `Link` only opens http(s) URLs and files of the open folder.
const keepUrl = (url: string) => url;

const components: Components = {
  code({ className, children }) {
    const text = String(children);
    const tag = /language-([\w+-]+)/.exec(className ?? "")?.[1];
    // Inline code has no fence tag and no line break.
    if (!tag && !text.includes("\n")) return <code className="md-code">{children}</code>;
    return <code className="hljs" dangerouslySetInnerHTML={{ __html: highlightTagToHtml(text.replace(/\n$/, ""), tag ?? "") }} />;
  },
  // A click must never navigate the app's own webview away; hovering explains where it goes.
  a: ({ href, children }) => <Link href={href}>{children}</Link>,
  img: ({ alt }) => <span className="text-3">{alt}</span>,
};

/** An assistant reply as markdown: headings, lists, tables, inline code and highlighted code blocks. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components} urlTransform={keepUrl}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
