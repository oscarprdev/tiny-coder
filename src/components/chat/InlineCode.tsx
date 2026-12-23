import { createContext, use, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { fileMention } from "../../lib/fileMention";
import type { FileTarget } from "../../lib/links";
import { blinkBlock } from "../../lib/selectionPainter";
import { mentionKey, useFileMentions } from "../../store/fileMentions";
import { useUi } from "../../store/ui";
import { useActiveRoot } from "../../store/workspace";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { Menu, MenuItem } from "../ui/Menu";
import { useTooltip } from "../ui/Tooltip";
import { useCopy } from "./CopyButton";

/** Set around a link's text: code in it is part of the link, whose click it leaves alone. */
export const InLink = createContext(false);

/** Set around the chat: elsewhere the Files tab is behind a dialog, so code only copies. */
export const CanOpenFiles = createContext(false);

/** Set where a dialog covers the Files tab and the folder may not be the link's: a file link is plain text. */
export const NoFileLinks = createContext(false);

interface CodeProps {
  text: string;
  children?: ReactNode;
}

/** Code in a sentence (`brew upgrade node`). A click copies it, or opens the file it names. */
export function InlineCode({ text, children }: CodeProps) {
  const inLink = use(InLink);
  const canOpen = use(CanOpenFiles);
  if (inLink) return <code className="md-code">{children}</code>;
  const Code = canOpen ? MaybeFileCode : CopyableCode;
  return <Code text={text}>{children}</Code>;
}

function MaybeFileCode({ text, children }: CodeProps) {
  const root = useActiveRoot();
  const target = useMemo(() => (root ? fileMention(text, root.path) : null), [text, root?.path]);
  if (!root || !target) return <CopyableCode text={text}>{children}</CopyableCode>;
  return (
    <LocatedCode rootId={root.id} target={target} text={text}>
      {children}
    </LocatedCode>
  );
}

/** What has the shape of a file: a chip once the folder turns out to have it. */
function LocatedCode({ rootId, target, text, children }: CodeProps & { rootId: string; target: FileTarget }) {
  const paths = useFileMentions((s) => s.found[mentionKey(rootId, target.path)]);
  const ask = useFileMentions((s) => s.ask);
  useEffect(() => ask(rootId, target.path), [ask, rootId, target.path]);
  if (!paths?.length) return <CopyableCode text={text}>{children}</CopyableCode>;
  return (
    <FileCode rootId={rootId} paths={paths} line={target.line} text={text}>
      {children}
    </FileCode>
  );
}

interface FileCodeProps extends CodeProps {
  rootId: string;
  /** At least one; several open a menu. */
  paths: string[];
  line: number | null;
}

function FileCode({ rootId, paths, line, text, children }: FileCodeProps) {
  const selectFile = useUi((s) => s.selectFile);
  const openPanel = useUi((s) => s.openPanel);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const first = paths[0]!;
  const several = paths.length > 1;
  const at = (path: string) => (line ? `${path}:${line}` : path);
  const { handlers, tooltip } = useTooltip(several ? `${paths.length} files` : at(first));
  const open = (path: string) => {
    selectFile(rootId, path, line ?? undefined);
    openPanel("files");
  };
  const run = (element: HTMLElement) => {
    if (several) setAnchor(element.getBoundingClientRect());
    else open(first);
  };
  return (
    <>
      {/* Not a button element, as in `CopyableCode`. */}
      <code
        className="md-code is-file"
        role={several ? "button" : "link"}
        aria-haspopup={several ? "menu" : undefined}
        aria-expanded={several ? anchor !== null : undefined}
        aria-label={several ? `${text}, ${paths.length} files` : `Open ${at(first)}`}
        tabIndex={0}
        {...handlers}
        onClick={(e) => {
          // The end of a drag that selected some of it, not a click.
          if (window.getSelection()?.isCollapsed === false) return;
          run(e.currentTarget);
        }}
        onKeyDown={(e: KeyboardEvent<HTMLElement>) => {
          if (e.key !== "Enter" && !(several && e.key === " ")) return;
          e.preventDefault();
          run(e.currentTarget);
        }}
      >
        <FileTypeIcon name={first} size={12} />
        {children}
      </code>
      {tooltip}
      {anchor && (
        <Menu anchor={anchor} width={320} className="chat-menu" onClose={() => setAnchor(null)}>
          {paths.map((path) => (
            <MenuItem
              key={path}
              icon={<FileTypeIcon name={path} size={14} />}
              label={<span className="file-choice">{at(path)}</span>}
              onSelect={() => {
                setAnchor(null);
                open(path);
              }}
            />
          ))}
        </Menu>
      )}
    </>
  );
}

function CopyableCode({ text, children }: { text: string; children?: ReactNode }) {
  const { copied, copy } = useCopy(text);
  const label = copied ? "Copied" : "Copy";
  const { handlers, tooltip, open } = useTooltip(label, undefined, { keepOnPress: true });
  const run = (element: HTMLElement) => {
    void copy().then((ok) => ok && blinkBlock(element));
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
