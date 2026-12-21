import { useEffect, useMemo, useRef } from "react";
import { Check, FolderOpen, List, PanelLeft, PanelRight, SquarePen } from "lucide-react";
import { groupTurns } from "../../lib/turns";
import type { Message } from "../../lib/types";
import { useAi } from "../../store/ai";
import { useUi } from "../../store/ui";
import { useShortcutLabel } from "../../store/shortcuts";
import { useActiveProject, useActiveRoot, useActiveThread, useWorkspace } from "../../store/workspace";
import { ProviderIcon } from "../ui/ProviderIcon";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";
import { Composer } from "./Composer";
import { CopyButton } from "./CopyButton";
import { Markdown } from "./Markdown";
import { Overview } from "./Overview";
import { ReferenceChip } from "./ReferenceChip";
import { Turn } from "./Steps";
import { Thinking } from "./Thinking";
import { TurnActions } from "./TurnActions";

const EMPTY: Message[] = [];

export function ChatView() {
  const project = useActiveProject();
  const root = useActiveRoot();
  const thread = useActiveThread();
  const projectCount = useWorkspace((s) => s.projects.length);
  const loaded = useWorkspace((s) => s.loaded);
  const messages = useWorkspace((s) => (thread ? (s.messages[thread.id] ?? EMPTY) : EMPTY));
  const sending = useWorkspace((s) => (thread ? (s.sending[thread.id] ?? false) : false));
  const draft = useWorkspace((s) => (thread ? (s.drafts[thread.id] ?? "") : ""));
  const live = useWorkspace((s) => (thread ? (s.live[thread.id] ?? EMPTY) : EMPTY));
  const openProject = useWorkspace((s) => s.openProject);
  const createThread = useWorkspace((s) => s.createThread);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const panelOpen = useUi((s) => s.panelOpen);
  const togglePanel = useUi((s) => s.togglePanel);
  const sidebarKey = useShortcutLabel("toggleSidebar");
  const newThreadKey = useShortcutLabel("newThread");
  const openProjectKey = useShortcutLabel("openProject");
  const panelKey = useShortcutLabel("togglePanel");
  const overviewOpen = useUi((s) => s.overviewOpen);
  const toggleOverview = useUi((s) => s.toggleOverview);
  const anyWorking = useWorkspace((s) => Object.values(s.sending).some(Boolean));
  const scrollRef = useRef<HTMLDivElement>(null);
  /** Follow new content only while the user is at the bottom, so reading back up is not interrupted. */
  const stickRef = useRef(true);
  const lastRole = messages[messages.length - 1]?.role;
  const items = useMemo(() => groupTurns(live.length > 0 ? [...messages, ...live] : messages, sending), [messages, live, sending]);
  const lastItem = items[items.length - 1];
  const showActions = !sending && lastRole !== "user";
  // A step still running says so itself; "Thinking…" is for the gaps between them.
  const stepRunning = live.some((m) => m.step && m.step.output == null);
  const liveTail = sending
    ? draft
      ? (
        <div className="message message-assistant">
          <Markdown text={draft} />
        </div>
      )
      : !stepRunning && (
        <div className="message message-activity" role="status">
          <Thinking />
        </div>
      )
    : null;

  useEffect(() => {
    stickRef.current = true;
  }, [thread?.id]);
  useEffect(() => {
    if (lastRole === "user") stickRef.current = true;
  }, [messages.length, lastRole]);
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, live, draft, sending, thread?.id]);

  return (
    <main className="chat">
      <header className="chat-topbar" data-tauri-drag-region>
        {!sidebarOpen && (
          <>
            <div className="traffic-light-space" data-tauri-drag-region />
            <div className="round-group">
              <IconButton label="Show sidebar" shortcut={sidebarKey} className="icon-btn-round" onClick={toggleSidebar}>
                <PanelLeft size={16} />
                {anyWorking && <span className="activity-dot" aria-label="A thread is working" />}
              </IconButton>
              <IconButton label="New thread" shortcut={newThreadKey} className="icon-btn-round" disabled={!project} onClick={() => void createThread()}>
                <SquarePen size={16} />
              </IconButton>
            </div>
          </>
        )}
        {project && (
          <div className="chat-title" data-tauri-drag-region>
            <span data-tauri-drag-region>{thread ? thread.title : project.name}</span>
            {thread && <span className="text-3" data-tauri-drag-region>{project.name}</span>}
          </div>
        )}
        <div className="flex-1" data-tauri-drag-region />
        {project && (
          <div className="pill-group">
            <IconButton label="Overview" active={overviewOpen} onClick={toggleOverview}>
              <List size={16} />
            </IconButton>
            {!panelOpen && (
              <IconButton label="Show panel" shortcut={panelKey} onClick={togglePanel}>
                <PanelRight size={16} />
              </IconButton>
            )}
          </div>
        )}
      </header>

      <div className="chat-body">
        <div className="chat-column">
          <div
            className="chat-scroll"
            ref={scrollRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            }}
          >
            {!loaded ? null : projectCount === 0 ? (
              <EmptyState
                title="Open a project"
                body="Pick a folder with code."
                action="Open Project"
                hint={openProjectKey}
                onAction={() => void openProject()}
              />
            ) : !thread ? (
              <EmptyState
                title={root ? `New thread in ${root.name}` : "Pick a project"}
                body="Describe what to build or fix."
                action={project ? "New Thread" : undefined}
                hint={newThreadKey}
                onAction={() => void createThread()}
              />
            ) : messages.length === 0 ? (
              <EmptyState title={thread.title} body="Ask anything about this project." />
            ) : (
              <div className="messages">
                {items.map((item) =>
                  item.kind === "turn" ? (
                    <Turn
                      key={item.id}
                      item={item}
                      after={item === lastItem ? (item.live ? liveTail : showActions ? <TurnActions messages={messages} /> : null) : null}
                    />
                  ) : (
                    <MessageItem key={item.message.id} message={item.message} />
                  ),
                )}
                {lastItem?.kind !== "turn" && (showActions ? <TurnActions messages={messages} /> : liveTail)}
              </div>
            )}
          </div>
          {project && <Composer />}
        </div>
        {project && (
          <div className={`overview-slot${overviewOpen ? "" : " is-collapsed"}`} inert={!overviewOpen}>
            <Overview />
          </div>
        )}
      </div>
    </main>
  );
}

function MessageItem({ message }: { message: Message }) {
  const modelProvider = useAi((s) => s.models.find((m) => m.name === message.text)?.provider ?? "claude");
  if (message.role === "model") {
    return (
      <div className="model-switch" role="separator">
        <span className="model-switch-line" />
        <span className="model-switch-label">
          <ProviderIcon provider={modelProvider} size={14} />
          Switched to {message.text}
        </span>
        <span className="model-switch-line" />
      </div>
    );
  }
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
  if (message.role === "user") {
    return (
      <div className="message message-user">
        <div className="bubble">
          {message.references.length > 0 && (
            <div className="bubble-refs">
              {message.references.map((r, i) => (
                <ReferenceChip key={i} reference={r} />
              ))}
            </div>
          )}
          {message.text}
        </div>
        <CopyButton text={message.text} label="Copy message" className="user-copy" />
      </div>
    );
  }
  return (
    <div className={`message message-${message.role}`}>
      {message.role === "assistant" ? <Markdown text={message.text} /> : message.text}
    </div>
  );
}

interface EmptyStateProps {
  title: string;
  body: string;
  action?: string;
  hint?: string;
  onAction?: () => void;
}

function EmptyState({ title, body, action, hint, onAction }: EmptyStateProps) {
  return (
    <div className="empty-state">
      <FolderOpen size={22} className="text-3" />
      <h2>{title}</h2>
      <p>{body}</p>
      {action && onAction && (
        <button type="button" className="btn btn-primary" onClick={onAction}>
          {action}
          {hint && <kbd>{hint}</kbd>}
        </button>
      )}
    </div>
  );
}
