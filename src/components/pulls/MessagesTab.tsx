import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, ExternalLink, MessageSquarePlus, Reply, TextQuote, Undo2 } from "lucide-react";
import { gitComment, gitResolveThread, openLink } from "../../lib/commands";
import { plainMarkdown } from "../../lib/githubMarkdown";
import { timeAgo } from "../../lib/links";
import { addComment, commentSelection, type ReferenceTarget } from "../../lib/references";
import type { CommentedCode, Conversation, ConversationItem, PullMessage, ReviewState } from "../../lib/types";
import type { Remote } from "../../lib/useRemote";
import { initials } from "../../store/profile";
import { usePullDialog } from "../../store/pullDialog";
import { hasDraft, useDraft } from "../../store/pullDrafts";
import { reportError, useToasts } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { placeLabel, useWorkspace } from "../../store/workspace";
import { Markdown } from "../chat/Markdown";
import { MarkdownEditor } from "../git/MarkdownEditor";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";

const VERDICT: Record<ReviewState, string> = {
  requested: "",
  approved: "approved",
  changesRequested: "requested changes",
  commented: "reviewed",
  dismissed: "had their review dismissed",
};

/** Lines of the diff that show above a comment before "Show more". */
const LINES_ABOVE = 3;
/** Lines of a message a reply quotes. */
const QUOTED_LINES = 8;

const open = (url: string) => void openLink(url).catch(reportError);

interface MessagesTabProps {
  rootId: string;
  number: number;
  /** The pull request on GitHub, once known. */
  url?: string;
  /** Its branch, once known: the agent is told which one the comment is about. */
  branch?: string;
  /** False when GitHub is not connected: only signed in can the messages be read. */
  connected: boolean;
  conversation: Remote<Conversation>;
  /** The message to bring into view. */
  focus: string | null;
  /** Reads the messages again, and their count in the overview. */
  reload: () => Promise<void>;
}

/** Everything written on a pull request, oldest first, and the field to write more. */
export function MessagesTab({ rootId, number, url, branch, connected, conversation, focus, reload }: MessagesTabProps) {
  const closeDialog = usePullDialog((s) => s.close);
  const openSettings = useUi((s) => s.openSettings);
  const { data, error, loading } = conversation;

  if (!connected) {
    return (
      <div className="pull-note">
        <span className="text-2">Connect GitHub to read and write messages</span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            closeDialog();
            openSettings("github");
          }}
        >
          Open Settings
        </button>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="pull-note">
        {error ? (
          <>
            <span className="field-error" role="alert">
              {error.message}
            </span>
            <button type="button" className="btn btn-sm" disabled={loading} onClick={() => void conversation.reload()}>
              Retry
            </button>
          </>
        ) : (
          <Spinner size={18} />
        )}
      </div>
    );
  }

  /** Writes on the pull request; true once it is there. */
  const send = async (body: string, thread: string | null) => {
    const where = placeLabel(rootId, `#${number}`);
    let note: string | null;
    try {
      note = await gitComment(rootId, number, body, thread);
    } catch (e) {
      reportError(e, `Comment failed · ${where}`);
      return false;
    }
    useToasts.getState().show(note ?? (thread ? "Replied" : "Commented"), where);
    // Not waited for: until the field is empty, the same text could be sent twice.
    void reload();
    return true;
  };

  const isFocused = (item: ConversationItem) => focus !== null && item.messages.some((m) => m.id === focus);
  const isMissing = focus !== null && !data.items.some(isFocused);

  return (
    <div className="pull-messages">
      {error && (
        <span className="field-error" role="alert">
          {error.message}
        </span>
      )}
      {isMissing && <div className="pull-notice">That message is gone or too far back to show</div>}
      {data.truncated && (
        <div className="pull-notice">
          Some messages aren't shown
          {url && (
            <button type="button" className="btn btn-sm" onClick={() => open(url)}>
              <ExternalLink size={12} />
              Open on GitHub
            </button>
          )}
        </div>
      )}
      {data.items.length === 0 && <span className="text-3">No messages yet</span>}
      {data.items.map((item) => (
        <ItemCard
          key={item.id}
          rootId={rootId}
          number={number}
          branch={branch}
          item={item}
          focused={isFocused(item)}
          send={send}
          reload={reload}
        />
      ))}
      <CommentForm
        draftKey={`comment:${rootId}:${number}`}
        label="New comment"
        placeholder="Write a comment"
        submitLabel="Comment"
        onSubmit={(body) => send(body, null)}
      />
    </div>
  );
}

interface ItemCardProps {
  rootId: string;
  number: number;
  branch?: string;
  item: ConversationItem;
  focused: boolean;
  send: (body: string, thread: string | null) => Promise<boolean>;
  reload: () => Promise<void>;
}

/** A comment, a review's summary, or a thread on some code with its replies. */
function ItemCard({ rootId, number, branch, item, focused, send, reload }: ItemCardProps) {
  const { code, resolved } = item;
  const draftKey = `reply:${item.id}`;
  const [replying, setReplying] = useState(() => hasDraft(draftKey));
  /** Reply was clicked. A form that comes back with its draft must not pull the view to it. */
  const [asked, setAsked] = useState(false);
  const [, setDraft] = useDraft(draftKey);
  /** The user's own fold; until then a resolved thread is closed. */
  const [unfolded, setUnfolded] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const closeDialog = usePullDialog((s) => s.close);
  const threadIsHere = useWorkspace((s) => {
    const thread = s.threads.find((t) => t.id === s.activeThreadId);
    return thread !== undefined && (thread.worktreeId ?? thread.projectId) === rootId;
  });
  const card = useRef<HTMLElement>(null);
  const isOpen = unfolded ?? (!resolved || focused);
  const last = item.messages[item.messages.length - 1];

  useEffect(() => {
    if (focused) card.current?.scrollIntoView({ block: "start" });
  }, [focused]);

  const reply = () => {
    // Only threads take replies. Anything else is answered by a comment that quotes it.
    const first = item.messages[0];
    if (!code && first && !hasDraft(draftKey)) setDraft(quote(first.body));
    setAsked(true);
    setReplying(true);
  };

  const stopReplying = () => {
    setDraft(null);
    setReplying(false);
  };

  const link = async (target: ReferenceTarget) => {
    const comment = branch && commentSelection(number, branch, item);
    if (!comment) return;
    setBusy(true);
    const added = await addComment(rootId, comment, target);
    setBusy(false);
    if (added) closeDialog();
  };

  const resolve = async () => {
    setBusy(true);
    try {
      await gitResolveThread(item.id, !resolved);
      // Back to what its new state shows.
      setUnfolded(null);
    } catch (e) {
      reportError(e, `${resolved ? "Unresolve" : "Resolve"} failed · ${placeLabel(rootId, `#${number}`)}`);
    }
    await reload();
    setBusy(false);
  };

  return (
    <article ref={card} className={`pull-item${focused ? " is-focused" : ""}${resolved ? " is-resolved" : ""}`}>
      {code && (
        <CodeHead rootId={rootId} code={code} resolved={resolved} isOpen={isOpen} onToggle={() => setUnfolded(!isOpen)} />
      )}
      {isOpen && (
        <>
          {code && code.lines.length > 0 && <CodeLines code={code} />}
          {item.messages.map((message, i) => (
            <MessageView key={message.id} message={message} verdict={i === 0 ? item.verdict : null} />
          ))}
          {replying ? (
            <CommentForm
              draftKey={draftKey}
              label="Reply"
              placeholder="Write a reply"
              submitLabel="Reply"
              autoFocus={asked}
              onSubmit={async (body) => {
                const sent = await send(body, code ? item.id : null);
                if (sent) setReplying(false);
                return sent;
              }}
              onCancel={stopReplying}
            />
          ) : (
            <div className="pull-item-actions">
              <button type="button" className="btn btn-sm" onClick={reply}>
                <Reply size={13} />
                Reply
              </button>
              <button
                type="button"
                className="btn btn-sm"
                title="Ask the agent about this in a new thread"
                disabled={busy || !branch}
                onClick={() => void link("new")}
              >
                <MessageSquarePlus size={13} />
                New thread
              </button>
              {threadIsHere && (
                <button
                  type="button"
                  className="btn btn-sm"
                  title="Ask the agent about this in the open thread"
                  disabled={busy || !branch}
                  onClick={() => void link("current")}
                >
                  <TextQuote size={13} />
                  Add to thread
                </button>
              )}
              <div className="flex-1" />
              {item.canResolve && (
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void resolve()}>
                  {resolved ? <Undo2 size={13} /> : <Check size={13} />}
                  {resolved ? "Unresolve" : "Resolve"}
                </button>
              )}
            </div>
          )}
        </>
      )}
      {!isOpen && last && (
        <button type="button" className="pull-folded truncate text-3" onClick={() => setUnfolded(true)}>
          {last.author}: {plainMarkdown(last.body).split("\n")[0]}
        </button>
      )}
    </article>
  );
}

/** The start of a message as a markdown quote, with room to write below it. */
function quote(body: string): string {
  const lines = plainMarkdown(body).split("\n");
  const kept = lines.length > QUOTED_LINES ? [...lines.slice(0, QUOTED_LINES), "…"] : lines;
  return `${kept.map((line) => `> ${line}`.trimEnd()).join("\n")}\n\n`;
}

interface CodeHeadProps {
  rootId: string;
  code: CommentedCode;
  resolved: boolean;
  isOpen: boolean;
  onToggle: () => void;
}

/** The file and lines a thread is about. The name opens the file; the arrow folds the thread. */
function CodeHead({ rootId, code, resolved, isOpen, onToggle }: CodeHeadProps) {
  const closeDialog = usePullDialog((s) => s.close);
  const selectFile = useUi((s) => s.selectFile);
  const openPanel = useUi((s) => s.openPanel);
  const { path, localPath, startLine, endLine, removed, outdated } = code;
  const lines = endLine === null ? "" : startLine === null || startLine === endLine ? `:${endLine}` : `:${startLine}-${endLine}`;
  const label = `${path}${lines}`;

  return (
    <header className="pull-code-head">
      <IconButton label={isOpen ? "Hide thread" : "Show thread"} size="sm" aria-expanded={isOpen} onClick={onToggle}>
        <ChevronRight size={14} className={`chevron${isOpen ? " is-open" : ""}`} />
      </IconButton>
      <button
        type="button"
        className="pull-file"
        title={localPath ? `Open ${label}` : label}
        disabled={!localPath}
        onClick={() => {
          if (!localPath) return;
          closeDialog();
          // Old-file and outdated lines are somewhere else by now.
          selectFile(rootId, localPath, removed || outdated ? undefined : (endLine ?? undefined));
          openPanel("files");
        }}
      >
        <FileTypeIcon name={path} size={13} />
        <span className="truncate">{label}</span>
      </button>
      {removed && <span className="badge">Removed</span>}
      {outdated && <span className="badge">Outdated</span>}
      {resolved && <span className="badge">Resolved</span>}
    </header>
  );
}

/** The diff a comment was written on. The commented lines are its last, so it shows from the end. */
function CodeLines({ code }: { code: CommentedCode }) {
  const [all, setAll] = useState(false);
  const { lines, startLine, endLine } = code;
  const commented = startLine !== null && endLine !== null ? endLine - startLine + 1 : 1;
  const hidden = all ? 0 : Math.max(0, lines.length - commented - LINES_ABOVE);

  return (
    <div className="pull-code">
      {hidden > 0 && (
        <button type="button" className="diff-note diff-note-btn" onClick={() => setAll(true)}>
          Show {hidden} more {hidden === 1 ? "line" : "lines"}
        </button>
      )}
      <div className="pull-code-scroll">
        <table className="diff-table">
          <tbody>
            {lines.slice(hidden).map((line, i) => (
              <tr key={hidden + i} className={`diff-line ${line.kind}`}>
                <td className="ln">{line.kind === "remove" ? line.oldLine : line.newLine}</td>
                <td className="code">{line.text || " "}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function MessageView({ message, verdict }: { message: PullMessage; verdict: ReviewState | null }) {
  const { author, bot, byAuthor, createdAt, edited, body, url } = message;
  return (
    <div className="pull-message">
      <span className="avatar" aria-hidden>
        {initials(author)}
      </span>
      <div className="pull-message-main">
        <header className="pull-message-head">
          <b className="truncate">{author}</b>
          {byAuthor && <span className="badge">Author</span>}
          {bot && <span className="badge">Bot</span>}
          {verdict && VERDICT[verdict] && <span className={`verdict is-${verdict}`}>{VERDICT[verdict]}</span>}
          <span className="text-3">
            <time dateTime={createdAt} title={new Date(createdAt).toLocaleString()}>
              {timeAgo(createdAt)}
            </time>
            {edited && " · edited"}
          </span>
          <div className="flex-1" />
          {url && (
            <IconButton label="Open on GitHub" size="sm" className="pull-message-link" onClick={() => open(url)}>
              <ExternalLink size={12} />
            </IconButton>
          )}
        </header>
        <div className="pull-text">
          <Markdown text={plainMarkdown(body)} />
        </div>
      </div>
    </div>
  );
}

interface CommentFormProps {
  /** Where its unsent text is kept. */
  draftKey: string;
  label: string;
  placeholder: string;
  submitLabel: string;
  autoFocus?: boolean;
  /** True once it was sent, which empties the field. */
  onSubmit: (body: string) => Promise<boolean>;
  onCancel?: () => void;
}

function CommentForm({ draftKey, label, placeholder, submitLabel, autoFocus, onSubmit, onCancel }: CommentFormProps) {
  const [text, setText] = useDraft(draftKey);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (busy || !text.trim()) return;
    setBusy(true);
    if (await onSubmit(text)) setText(null);
    setBusy(false);
  };

  return (
    <div className="pull-comment-form">
      <MarkdownEditor
        label={label}
        value={text}
        rows={3}
        placeholder={placeholder}
        disabled={busy}
        autoFocus={autoFocus}
        onChange={setText}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.metaKey && !e.nativeEvent.isComposing) void submit();
        }}
      />
      <div className="dialog-actions">
        {onCancel && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="button" className="btn btn-sm btn-primary" disabled={busy || !text.trim()} onClick={() => void submit()}>
          {submitLabel}
          <kbd>⌘↩</kbd>
        </button>
      </div>
    </div>
  );
}
