import { createContext, use, type KeyboardEvent, type ReactNode } from "react";
import { useTooltip } from "../ui/Tooltip";
import { useCopy } from "./CopyButton";

/** Set around a link's text: code in it is part of the link, whose click it leaves alone. */
export const InLink = createContext(false);

/** Code in a sentence (`brew upgrade node`). A click copies it. */
export function InlineCode({ text, children }: { text: string; children?: ReactNode }) {
  return use(InLink) ? <code className="md-code">{children}</code> : <CopyableCode text={text}>{children}</CopyableCode>;
}

function CopyableCode({ text, children }: { text: string; children?: ReactNode }) {
  const { copied, copy } = useCopy(text);
  const label = copied ? "Copied" : "Copy";
  const { handlers, tooltip, open } = useTooltip(label, undefined, { keepOnPress: true });
  const run = (element: HTMLElement) => {
    copy();
    open(element);
  };
  return (
    <>
      {/* Not a button element: that one doesn't wrap with its line, nor can its text be selected. */}
      <code
        className="md-code is-copyable"
        role="button"
        tabIndex={0}
        aria-label={`${label} ${text}`}
        {...handlers}
        onClick={(e) => {
          // The end of a drag that selected some of it, not a click.
          if (window.getSelection()?.isCollapsed === false) return;
          run(e.currentTarget);
        }}
        onKeyDown={(e: KeyboardEvent<HTMLElement>) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          run(e.currentTarget);
        }}
      >
        {children}
      </code>
      {tooltip}
    </>
  );
}
