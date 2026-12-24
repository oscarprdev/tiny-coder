import { Fragment, memo, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { layoutChat } from "../../lib/chatLayout";
import { markOf } from "../../lib/providers";
import { groupTurns } from "../../lib/turns";
import type { QueuedMessage } from "../../lib/messageQueue";
import type { Message } from "../../lib/types";
import { useComposerGlide } from "../../lib/useComposerGlide";
import { useScrollFades } from "../../lib/useScrollFade";
import { useAi } from "../../store/ai";
import { useNoBotModel } from "../../store/models";
import { NO_THREAD } from "../../store/composerDrafts";
import { ChatPreview, useLocalSkillPreview } from "../../store/skillPreview";
import { useUi } from "../../store/ui";
import { ChatScope, loadThread, useActiveThread, useWorkspace } from "../../store/workspace";
import { ProviderIcon } from "../ui/ProviderIcon";
import { ReadError } from "../ui/ReadError";
import { TextSelectionLayer } from "../ui/TextSelectionLayer";
import { Spinner } from "../ui/Spinner";
import { AgentDock } from "./AgentDock";
import { Composer } from "./Composer";
import { GhostKeys } from "./GhostKeys";
import { CanOpenFiles, NoFileLinks } from "./InlineCode";
import { LiveRun } from "./LiveRun";
import { LiveTail } from "./LiveTail";
import { LiveTurn } from "./LiveTurn";
import { QueuedMessages } from "./QueuedMessages";
import { ReplyTo } from "./ReplyTo";
import { onSelectionEnd } from "./SelectionTooltip";
import { Turn } from "./Turn";
import { TurnActions } from "./TurnActions";
import { UserMessage } from "./UserMessage";

const EMPTY: Message[] = [];
const NO_RUNS: string[] = [];
const NO_QUEUE: QueuedMessage[] = [];
/** The room under the last message: `.messages` and `.chat-scroll` bottom padding. */
const SCROLL_PADDING_BOTTOM = 56;
/** `.chat-scroll` top padding. */
const SCROLL_PADDING_TOP = 16;

interface ChatProps {
  /** The question over an empty thread's composer. Null when there is nothing to write to: no composer. */
  greeting: ReactNode;
  /** In the place of the messages, when there is something else to say; `null` leaves them empty. */
  instead?: ReactNode;
  /**
   * Above the composer while no agent works, in the thread's chat only. `messages` are null until
   * the last answer can be acted on.
   */
  idle?: (messages: Message[] | null) => ReactNode;
}

/**
 * The messages, sub-agents and composer of the thread in scope: the open one, or a bot's (`ScopedChat`).
 */
export function Chat({ greeting, instead, idle }: ChatProps) {
  const scoped = use(ChatScope) !== null;
  const thread = useActiveThread();
  const loaded = useWorkspace((s) => s.loaded);
  const saved = useWorkspace((s) => (thread ? s.messages[thread.id] : undefined));
  const messages = saved ?? EMPTY;
  const sending = useWorkspace((s) => (thread ? (s.sending[thread.id] ?? false) : false));
  const runs = useWorkspace((s) => (thread ? s.runs[thread.id] : undefined)) ?? NO_RUNS;
  const queue = useWorkspace((s) => (thread ? s.queued[thread.id] : undefined)) ?? NO_QUEUE;
  /** An agent is at work here: on the thread's turn, or on a message run in parallel. */
  const working = sending || runs.length > 0;
  const preview = useLocalSkillPreview();
  const noModel = useNoBotModel(thread);
  const openSettings = useUi((s) => s.openSettings);
  const scrollRef = useRef<HTMLDivElement>(null);
  /** Follow the end only while the user is at the bottom, so reading back up is not interrupted. */
  const stickRef = useRef(true);
  const lastTopRef = useRef(0);
  /** A caption's message is being scrolled to: it starts near the end, which must not take hold again. */
  const jumpingRef = useRef(false);
  const letGo = useCallback(() => {
    stickRef.current = false;
    jumpingRef.current = true;
  }, []);
  const more = useScrollFades(scrollRef, SCROLL_PADDING_BOTTOM, { top: SCROLL_PADDING_TOP });
  const slotRef = useRef<HTMLDivElement>(null);
  /** Nothing said yet: the composer waits in the middle, under a question. */
  const centered = loaded && greeting !== null && (!thread || saved?.length === 0);
  // A thread still loading is not the same view, so opening an old empty one does not glide. Nor is
  // having no composer: the one that first shows was nowhere before.
  const view = greeting === null ? "none" : !thread ? "" : saved ? thread.id : "loading";
  useComposerGlide({ slot: slotRef, scroll: scrollRef, centered, view });
  const last = messages[messages.length - 1];
  /** The message sent last, if nothing came after it. It keeps its id when it leaves the queue. */
  const lastSent = queue[queue.length - 1]?.id ?? (last?.role === "user" ? last.id : null);
  const items = useMemo(() => groupTurns(messages), [messages]);
  // Answers show in the order they ended, which is not always the order they are saved in.
  const rows = useMemo(() => layoutChat(items, runs), [items, runs]);
  const lastRow = rows[rows.length - 1];
  const actionable = !working && !(lastRow?.kind === "message" && lastRow.message.role === "user");
  // The running turn goes under its own message: one run in parallel may have come after it.
  const asked = sending
    ? items.reduce<Message | null>(
        (found, item) => (item.kind === "message" && item.message.role === "user" && !item.message.run ? item.message : found),
        null,
      )
    : null;
  // Answers below the running turn would leave the end of the chat looking done.
  const tail = sending && lastRow?.kind !== "live" && !(lastRow?.kind === "message" && lastRow.message === asked);

  const followEnd = useCallback(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, []);
  /**
   * Keeps the end in view while the element changes size: the messages (streaming, folds opening
   * and closing) or the scroll area itself (the composer growing). Runs before paint.
   */
  const followResize = useCallback(
    (node: HTMLDivElement) => {
      const observer = new ResizeObserver(followEnd);
      observer.observe(node);
      return () => observer.disconnect();
    },
    [followEnd],
  );
  const attachScroll = useCallback(
    (node: HTMLDivElement) => {
      scrollRef.current = node;
      return followResize(node);
    },
    [followResize],
  );
  useEffect(() => {
    stickRef.current = true;
  }, [thread?.id]);
  useEffect(() => {
    if (lastSent) stickRef.current = true;
  }, [lastSent]);
  useEffect(followEnd, [messages.length, queue.length, working, thread?.id, followEnd]);


  return (
    // The Files tab is of the open thread's folder, so another chat's files only show as text.
    <NoFileLinks value={scoped}>
      <ChatPreview value={scoped ? preview : null}>
        <div className={`chat-column${centered ? " is-centered" : ""}`}>
          <div
            className={`chat-scroll scroll-fade fade-top${more.above ? " has-above" : ""}${more.below ? " has-more" : ""}`}
            ref={attachScroll}
            onScroll={(e) => {
              const el = e.currentTarget;
              const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              const up = el.scrollTop < lastTopRef.current;
              if (!near || !up) jumpingRef.current = false;
              // Only scrolling up lets go: content can grow again before this event arrives.
              if (near) {
                if (!jumpingRef.current) stickRef.current = true;
              } else if (up) stickRef.current = false;
              lastTopRef.current = el.scrollTop;
            }}
          >
            {instead !== undefined ? (
              instead
            ) : !thread || messages.length === 0 ? null : (
              <CanOpenFiles value={!scoped}>
                <div
                  className="messages"
                  ref={followResize}
                  onMouseDown={(e) => onSelectionEnd(e)}
                >
                  {rows.map((row) => {
                    if (row.kind === "turn") {
                      const { item, answers } = row;
                      return (
                        <Fragment key={item.id}>
                          {answers && <ReplyTo message={answers} onJump={letGo} />}
                          <Turn item={item} last={actionable && row === lastRow} />
                        </Fragment>
                      );
                    }
                    if (row.kind === "live") {
                      return <LiveRun key={`live-${row.run}`} run={row.run} answers={row.answers} onJump={letGo} />;
                    }
                    return (
                      <Fragment key={row.message.id}>
                        <MessageItem message={row.message} />
                        {row.message === asked && <LiveTurn threadId={thread.id} />}
                      </Fragment>
                    );
                  })}
                  {actionable && lastRow?.kind !== "turn" && <TurnActions />}
                  {tail && <LiveTail threadId={thread.id} asked={asked} onJump={letGo} />}
                  <QueuedMessages threadId={thread.id} queue={queue} running={sending} />
                  <TextSelectionLayer />
                </div>
              </CanOpenFiles>
            )}
          </div>
          {thread && (
            <CanOpenFiles value={!scoped}>
              <AgentDock key={thread.id} threadId={thread.id} items={items} live={sending} runs={runs} />
            </CanOpenFiles>
          )}
          {/* The sub-agents at work have this place while they are. */}
          {!working && idle?.(actionable && messages.length > 0 ? messages : null)}
          {greeting !== null && (
            <div className="composer-slot" ref={slotRef}>
              {/* By thread, so it only fades where the first message was sent, not when another thread opens. */}
              <h2 key={thread?.id} className={`composer-greeting${centered ? "" : " is-gone"}`}>
                <GhostKeys draftKey={thread?.id ?? NO_THREAD} />
                <span>{greeting}</span>
              </h2>
              {noModel && (
                <div className="bot-no-model">
                  <span className="text-2">Bots need Claude Code or OpenAI</span>
                  <button type="button" className="btn btn-sm" onClick={() => openSettings("providers")}>
                    Connect
                  </button>
                </div>
              )}
              <Composer />
            </div>
          )}
        </div>
      </ChatPreview>
    </NoFileLinks>
  );
}

/** The chat of a thread that is not the open one, which it never changes. */
export function ScopedChat({ threadId, greeting }: { threadId: string; greeting: string }) {
  const unread = useWorkspace((s) => s.messages[threadId] === undefined);
  const [failed, setFailed] = useState<{ threadId: string; message: string } | null>(null);
  const read = useCallback(() => {
    setFailed(null);
    void loadThread(threadId).then((message) => message !== null && setFailed({ threadId, message }));
  }, [threadId]);
  useEffect(read, [read]);

  return (
    <ChatScope value={threadId}>
      <Chat
        greeting={greeting}
        instead={unread && failed?.threadId === threadId ? <ReadError message={failed.message} onRetry={read} /> : undefined}
      />
    </ChatScope>
  );
}

/** "Switched to <model>" between two messages. Those saved before the id was have only the name. */
function ModelSwitch({ name, id }: { name: string; id: string | null | undefined }) {
  const provider = useAi((s) => markOf(id ?? s.models.find((m) => m.name === name)?.id ?? name));
  return (
    <div className="model-switch" role="separator">
      <span className="model-switch-line" />
      <span className="model-switch-label">
        {provider && <ProviderIcon provider={provider} size={14} />}
        Switched to {name}
      </span>
      <span className="model-switch-line" />
    </div>
  );
}

/** What is not the agent's: the user's messages and the dividers. */
const MessageItem = memo(function MessageItem({ message }: { message: Message }) {
  if (message.role === "model") return <ModelSwitch name={message.text} id={message.model} />;
  if (message.role === "summary") {
    // "Summarizing thread..." while /compact runs, "Summarized thread" once it is done.
    const running = message.text.endsWith("...");
    return (
      <div className="model-switch" role="separator">
        <span className="model-switch-line" />
        <span className="model-switch-label">
          {running ? <Spinner size={14} /> : <Check size={14} />}
          {message.text}
        </span>
        <span className="model-switch-line" />
      </div>
    );
  }
  return <UserMessage message={message} />;
});
