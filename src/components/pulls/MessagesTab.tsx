import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, CircleCheck, Ellipsis, ExternalLink, FileSymlink, MessageSquarePlus, Reply, TextQuote, Undo2 } from "lucide-react";
import { gitComment, gitResolveThread, openLink } from "../../lib/commands";
import { plainMarkdown } from "../../lib/githubMarkdown";
import { timeAgo } from "../../lib/links";
import { addComment, commentSelection, type ReferenceTarget } from "../../lib/references";
import type { CommentedCode, Conversation, ConversationItem, PullMessage, ReviewState } from "../../lib/types";
import type { Remote } from "../../lib/useRemote";
import { useForge } from "../../store/forge";
import { usePullDialog } from "../../store/pullDialog";
import { hasDraft, useDraft } from "../../store/pullDrafts";
import { reportError, useToasts } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { placeLabel, useWorkspace } from "../../store/workspace";
import { Markdown } from "../chat/Markdown";
import { MarkdownEditor } from "../git/MarkdownEditor";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { Collapse } from "../ui/Collapse";
import { FadeScroll } from "../ui/FadeScroll";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { Loading, Skeleton, SkeletonText } from "../ui/Skeleton";
import { Spinner } from "../ui/Spinner";
import { StatusMark, type Tone } from "../ui/StatusMark";
import { ROLE } from "./DescriptionTab";

const VERDICT: Record<ReviewState, string> = {
  requested: "commented",
  approved: "approved",
  changesRequested: "requested changes",
  commented: "reviewed",
  dismissed: "had their review dismissed",
};

/** Only what decides something has a colour. */
const VERDICT_TONE: Partial<Record<ReviewState, Tone>> = { approved: "good", changesRequested: "bad" };

/** Lines of the diff that show above a comment before "Show more". */
const LINES_ABOVE = 3;
/** Lines of a message a reply quotes. */
const QUOTED_LINES = 8;

const open = (url: string) => void openLink(url).catch(reportError);

interface MessagesTabProps {
  rootId: string;
  number: number;
  /** The pull request on the web, once known. */
  url?: string;
  /** Its branch, once known: the agent is told which one the comment is about. */
  branch?: string;
  /** False when the forge is not connected: only signed in can the messages be read. */
  connected: boolean;
  conversation: Remote<Conversation>;
  /** The message to bring into view. */
  focus: string | null;
  /** Reads the messages again, and their count in the overview. */
  reload: () => Promise<void>;
}

/** Everything written on a pull request, oldest first, scrolling over the field that writes more. */
export function MessagesTab({ rootId, number, url, branch, connected, conversation, focus, reload }: MessagesTabProps) {
  const closeDialog = usePullDialog((s) => s.close);
  const openSettings = useUi((s) => s.openSettings);
  const forge = useForge(rootId);
  const { data, error, loading } = conversation;
  const list = useRef<HTMLDivElement>(null);
  /** A new comment was sent and is not listed yet: it will be at the end, maybe out of sight. */
  const awaited = useRef(false);
  const count = data?.items.length;
  useLayoutEffect(() => {
    if (!awaited.current || !list.current) return;
    awaited.current = false;
    list.current.scrollTop = list.current.scrollHeight;
  }, [count]);

  if (!connected) {
    return (
      <div className="pull-note">
        <span className="text-2">Connect {forge.name} to read and write messages</span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            closeDialog();
            openSettings("git");
          }}
        >
          Open Settings
        </button>
      </div>
    );
  }

  if (!data) {
    if (!error) return <MessagesSkeleton />;
    return (
      <div className="pull-note">
        <span className="field-error" role="alert">
          {error.message}
        </span>
        <Button className="btn btn-sm" busy={loading} onClick={() => void conversation.reload()}>
          Retry
        </Button>
      </div>
    );
  }

  /** Writes on the pull request; true once it is there. */
  const send = async (body: string, thread: string | null) => {
    const where = placeLabel(rootId, forge.ref(number));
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

  /** A comment from the field at the bottom. */
  const comment = async (body: string) => {
    const sent = await send(body, null);
    if (sent) awaited.current = true;
    return sent;
  };

  return (
    <div className="pull-messages">
      <FadeScroll scroller={list} top={0} padding={4} className="pull-thread fade-list">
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
              <button type="button" className="md-link out-link" onClick={() => open(url)}>
                {forge.openLabel}
                <ExternalLink size={12} />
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
      </FadeScroll>
      <CommentForm
        draftKey={`comment:${rootId}:${number}`}
        label="New comment"
        placeholder="Write a comment"
        submitLabel="Comment"
        onSubmit={comment}
      />
    </div>
  );
}

/** Two comments, in the boxes the real ones come in. */
function MessagesSkeleton() {
  return (
    <Loading label="Loading messages" className="pull-messages">
      <div className="pull-thread fade-list">
        {[
          { name: 84, lines: ["88%", "94%", "52%"] },
          { name: 112, lines: ["76%", "38%"] },
        ].map(({ name, lines }) => (
          <div key={name} className="pull-card pull-message">
            <div className="pull-message-head">
              <Skeleton width={22} height={22} round />
              <Skeleton width={name} />
              <Skeleton width={48} />
            </div>
            <div className="pull-card-body">
              <SkeletonText widths={lines} />
            </div>
          </div>
        ))}
      </div>
    </Loading>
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

/** A comment, a review's summary, or a thread with its replies. */
function ItemCard({ rootId, number, branch, item, focused, send, reload }: ItemCardProps) {
  const { code, resolved } = item;
  const forge = useForge(rootId);
  /** It has a foot to reply in, rather than a button on its only message. */
  const isThread = item.replies && (code !== null || item.canResolve || item.messages.length > 1);
  /** An approval says nothing, so there is nothing to answer or hand over. */
  const isBare = item.messages[0]?.body === "";
  const draftKey = `reply:${item.id}`;
  const [replying, setReplying] = useState(() => hasDraft(draftKey));
  /** Reply was clicked. A form that comes back with its draft must not pull the view to it. */
  const [asked, setAsked] = useState(false);
  const [, setDraft] = useDraft(draftKey);
  /** The user's own fold; until then a resolved thread is closed. */
  const [unfolded, setUnfolded] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<"link" | "resolve" | null>(null);
  const closeDialog = usePullDialog((s) => s.close);
  const threadIsHere = useWorkspace((s) => {
    const thread = s.threads.find((t) => t.id === s.activeThreadId);
    return thread !== undefined && (thread.worktreeId ?? thread.projectId) === rootId;
  });
  const card = useRef<HTMLElement>(null);
  const isOpen = !code || (unfolded ?? (!resolved || focused));
  const last = item.messages[item.messages.length - 1];

  useEffect(() => {
    if (focused) card.current?.scrollIntoView({ block: "start" });
  }, [focused]);

  const reply = () => {
    setAsked(true);
    setReplying(true);
  };

  /** What takes no replies is answered by a comment that quotes it. */
  const sendReply = async (body: string) => {
    const first = item.messages[0];
    const sent = await send(item.replies || !first ? body : quote(first.body) + body, item.replies ? item.id : null);
    if (sent) setReplying(false);
    return sent;
  };

  const stopReplying = () => {
    setDraft(null);
    setReplying(false);
  };

  const link = async (target: ReferenceTarget) => {
    const comment = branch && commentSelection(forge.id, number, branch, item);
    if (!comment) return;
    setBusy("link");
    const added = await addComment(rootId, comment, target);
    setBusy(null);
    if (added) closeDialog();
  };

  const resolve = async () => {
    setBusy("resolve");
    try {
      await gitResolveThread(rootId, number, item.id, !resolved);
      // Back to what its new state shows.
      setUnfolded(null);
    } catch (e) {
      reportError(e, `${resolved ? "Unresolve" : "Resolve"} failed · ${placeLabel(rootId, forge.ref(number))}`);
    }
    await reload();
    setBusy(null);
  };

  const more = (
    <MoreMenu
      openLabel={forge.openLabel}
      url={item.messages[0]?.url}
      disabled={busy !== null || !branch}
      onNewThread={() => void link("new")}
      onAddToThread={threadIsHere ? () => void link("current") : undefined}
    />
  );
  const resolveButton = item.canResolve && (
    <Button className="btn btn-sm" busy={busy === "resolve"} disabled={busy !== null} onClick={() => void resolve()}>
      {resolved ? "Unresolve" : "Resolve"}
    </Button>
  );

  const content = (
    <>
      {code && code.lines.length > 0 && <CodeLines code={code} />}
      {item.messages.map((message, i) => (
        <MessageView
          key={message.id}
          message={message}
          verdict={i === 0 ? item.verdict : null}
          isReply={i > 0}
          inThread={code !== null || i > 0}
          openLabel={forge.openLabel}
        >
          {!code && !isBare && i === 0 && (
            <>
              {!isThread && (
                <IconButton label="Reply" size="sm" disabled={replying} onClick={reply}>
                  <Reply size={14} />
                </IconButton>
              )}
              {more}
            </>
          )}
        </MessageView>
      ))}
      {replying ? (
        <div className="pull-item-foot">
          <CommentForm
            draftKey={draftKey}
            label="Reply"
            placeholder="Write a reply"
            submitLabel="Reply"
            autoFocus={asked}
            note={item.replies ? undefined : `${forge.name} will show ${last?.author}'s message quoted above it`}
            onSubmit={sendReply}
            onCancel={stopReplying}
          >
            {resolveButton}
          </CommentForm>
        </div>
      ) : (
        isThread && (
          <div className="pull-item-foot is-closed">
            <button type="button" className="pull-reply" onClick={reply}>
              Write a reply
            </button>
            {resolveButton}
          </div>
        )
      )}
    </>
  );

  return (
    <article ref={card} className={`pull-card pull-item${focused ? " is-focused" : ""}${resolved ? " is-resolved" : ""}`}>
      {code && (
        <CodeHead rootId={rootId} code={code} resolved={resolved} isOpen={isOpen} onToggle={() => setUnfolded(!isOpen)}>
          {item.canResolve && (
            <IconButton
              label={resolved ? "Unresolve" : "Resolve"}
              size="sm"
              disabled={busy !== null}
              onClick={() => void resolve()}
            >
              {busy === "resolve" ? <Spinner size={13} /> : resolved ? <Undo2 size={14} /> : <CircleCheck size={14} />}
            </IconButton>
          )}
          {more}
        </CodeHead>
      )}
      {code ? <Collapse open={isOpen}>{content}</Collapse> : content}
      {!isOpen && last && (
        <button type="button" className="pull-folded truncate text-3" onClick={() => setUnfolded(true)}>
          {last.author}: {plainMarkdown(last.body).split("\n")[0]}
        </button>
      )}
    </article>
  );
}

interface MoreMenuProps {
  openLabel: string;
  /** Where it is on the web. */
  url?: string;
  /** Turns the agent's items off. */
  disabled: boolean;
  onNewThread: () => void;
  /** Absent when no thread of this folder is open. */
  onAddToThread?: () => void;
}

/** What else can be done with a message: hand it to the agent, or see it on the web. */
function MoreMenu({ openLabel, url, disabled, onNewThread, onAddToThread }: MoreMenuProps) {
  const menu = useMenuAnchor();
  const pick = (action: () => void) => () => {
    menu.close();
    action();
  };
  return (
    <>
      <IconButton label="More" size="sm" aria-haspopup="menu" onClick={(e) => menu.openAt(e)}>
        <Ellipsis size={15} />
      </IconButton>
      {menu.anchor && (
        <Menu anchor={menu.anchor} align="end" onClose={menu.close}>
          <MenuItem icon={<MessageSquarePlus size={14} />} label="New thread" disabled={disabled} onSelect={pick(onNewThread)} />
          {onAddToThread && (
            <MenuItem icon={<TextQuote size={14} />} label="Add to thread" disabled={disabled} onSelect={pick(onAddToThread)} />
          )}
          {url && (
            <>
              <MenuSeparator />
              <MenuItem icon={<ExternalLink size={14} />} label={openLabel} onSelect={pick(() => open(url))} />
            </>
          )}
        </Menu>
      )}
    </>
  );
}

/** The start of a message as a markdown quote, with room to write below it. */
function quote(body: string): string {
  const lines = plainMarkdown(body, true).split("\n");
  const kept = lines.length > QUOTED_LINES ? [...lines.slice(0, QUOTED_LINES), "…"] : lines;
  return `${kept.map((line) => `> ${line}`.trimEnd()).join("\n")}\n\n`;
}

interface CodeHeadProps {
  rootId: string;
  code: CommentedCode;
  resolved: boolean;
  isOpen: boolean;
  onToggle: () => void;
  /** The thread's own buttons, after the one that opens the file. */
  children: ReactNode;
}

function linesLabel({ startLine, endLine }: CommentedCode): string {
  if (endLine === null) return "";
  return startLine === null || startLine === endLine ? `Line ${endLine}` : `Lines ${startLine}–${endLine}`;
}

/** The file and lines a thread is about, which fold the thread. */
function CodeHead({ rootId, code, resolved, isOpen, onToggle, children }: CodeHeadProps) {
  const closeDialog = usePullDialog((s) => s.close);
  const selectFile = useUi((s) => s.selectFile);
  const openPanel = useUi((s) => s.openPanel);
  const { path, localPath, endLine, removed, outdated } = code;

  return (
    <header className="pull-card-head">
      <button type="button" className="pull-file" aria-expanded={isOpen} title={path} onClick={onToggle}>
        <ChevronRight size={14} className={`chevron${isOpen ? " is-open" : ""}`} />
        <span className="pull-file-name truncate">{path}</span>
        <span className="pull-file-lines text-2">{linesLabel(code)}</span>
      </button>
      {removed && <span className="badge is-outline">Removed</span>}
      {outdated && <span className="badge is-outline">Outdated</span>}
      {resolved && (
        <span className="verdict">
          <StatusMark tone="good" size={14} />
          Resolved
        </span>
      )}
      {localPath && (
        <IconButton
          label="Open file"
          size="sm"
          onClick={() => {
            closeDialog();
            // Old-file and outdated lines are somewhere else by now.
            selectFile(rootId, localPath, removed || outdated ? undefined : (endLine ?? undefined));
            openPanel("files");
          }}
        >
          <FileSymlink size={14} />
        </IconButton>
      )}
      {children}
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

interface MessageViewProps {
  message: PullMessage;
  verdict: ReviewState | null;
  /** Not the first of its thread. */
  isReply: boolean;
  /** One of a thread, whose head has the buttons for all of it. */
  inThread: boolean;
  openLabel: string;
  /** Buttons at the end of its head. */
  children?: ReactNode;
}

function MessageView({ message, verdict, isReply, inThread, openLabel, children }: MessageViewProps) {
  const { author, avatar, role, bot, byAuthor, createdAt, edited, body, url } = message;
  const tone = verdict && VERDICT_TONE[verdict];
  const about = [edited && "Edited", role && ROLE[role], byAuthor && "Author"].filter(Boolean).join(" · ");
  return (
    <div className="pull-message">
      <header className="pull-message-head">
        <Avatar name={author} url={avatar} />
        <b className="truncate">{author}</b>
        {bot && <span className="badge is-outline">Bot</span>}
        <span className={tone ? "verdict" : "text-2"}>
          {tone && <StatusMark tone={tone} size={14} />}
          {verdict ? VERDICT[verdict] : isReply ? "replied" : "commented"}
        </span>
        <time className="text-3" dateTime={createdAt} title={new Date(createdAt).toLocaleString()}>
          {timeAgo(createdAt)}
        </time>
        <div className="flex-1" />
        {about && <span className="text-3">{about}</span>}
        {inThread && url && (
          <IconButton label={openLabel} size="sm" onClick={() => open(url)}>
            <ExternalLink size={13} />
          </IconButton>
        )}
        {children}
      </header>
      {body && (
        <div className="pull-card-body pull-text">
          <Markdown text={plainMarkdown(body)} />
        </div>
      )}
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
  /** What to know before sending it. */
  note?: string;
  /** True once it was sent, which empties the field. */
  onSubmit: (body: string) => Promise<boolean>;
  onCancel?: () => void;
  /** More buttons, before the one that sends. */
  children?: ReactNode;
}

function CommentForm({ draftKey, label, placeholder, submitLabel, autoFocus, note, onSubmit, onCancel, children }: CommentFormProps) {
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
        {note && <span className="pull-form-note text-3">{note}</span>}
        {onCancel && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        )}
        {children}
        <Button className="btn btn-sm btn-primary" busy={busy} disabled={!text.trim()} onClick={() => void submit()}>
          {submitLabel}
          <kbd>⌘↩</kbd>
        </Button>
      </div>
    </div>
  );
}
