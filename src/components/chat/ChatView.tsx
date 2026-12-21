import { useEffect, useRef } from "react";
import { Folder, FolderOpen, List, PanelLeft, PanelRight, SquarePen } from "lucide-react";
import type { Message } from "../../lib/types";
import { useUi } from "../../store/ui";
import { useActiveProject, useActiveThread, useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Composer } from "./Composer";
import { Overview } from "./Overview";

const EMPTY: Message[] = [];

export function ChatView() {
  const project = useActiveProject();
  const thread = useActiveThread();
  const projectCount = useWorkspace((s) => s.projects.length);
  const loaded = useWorkspace((s) => s.loaded);
  const messages = useWorkspace((s) => (thread ? (s.messages[thread.id] ?? EMPTY) : EMPTY));
  const sending = useWorkspace((s) => (thread ? (s.sending[thread.id] ?? false) : false));
  const openProject = useWorkspace((s) => s.openProject);
  const createThread = useWorkspace((s) => s.createThread);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const panelOpen = useUi((s) => s.panelOpen);
  const togglePanel = useUi((s) => s.togglePanel);
  const overviewOpen = useUi((s) => s.overviewOpen);
  const toggleOverview = useUi((s) => s.toggleOverview);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, thread?.id]);

  return (
    <main className="chat">
      <header className="chat-topbar" data-tauri-drag-region>
        {!sidebarOpen && (
          <>
            <div className="traffic-light-space" data-tauri-drag-region />
            <IconButton label="Show sidebar (⌘B)" onClick={toggleSidebar}>
              <PanelLeft size={16} />
            </IconButton>
            <IconButton label="New thread (⌘N)" disabled={!project} onClick={() => void createThread()}>
              <SquarePen size={16} />
            </IconButton>
          </>
        )}
        {project && (
          <div className="chat-title" data-tauri-drag-region>
            <Folder size={15} className="text-2" />
            <span data-tauri-drag-region>{thread ? thread.title : project.name}</span>
            {thread && <span className="text-3" data-tauri-drag-region>{project.name}</span>}
          </div>
        )}
        <div className="flex-1" data-tauri-drag-region />
        {project && (
          <div className="segmented">
            <IconButton label="Toggle overview" active={overviewOpen} onClick={toggleOverview}>
              <List size={16} />
            </IconButton>
            {!panelOpen && (
              <IconButton label="Show side panel (⌥⌘B)" onClick={togglePanel}>
                <PanelRight size={16} />
              </IconButton>
            )}
          </div>
        )}
      </header>

      <div className="chat-body">
        <div className="chat-column">
          <div className="chat-scroll" ref={scrollRef}>
            {!loaded ? null : projectCount === 0 ? (
              <EmptyState
                title="Open a project to start"
                body="Pick a folder with code. Tiny Coder shows its threads, branch, changes, files and a terminal."
                action="Open Project"
                hint="⌘O"
                onAction={() => void openProject()}
              />
            ) : !thread ? (
              <EmptyState
                title={project ? `New thread in ${project.name}` : "Pick a project"}
                body="Describe what you want to build or fix. Messages are saved per thread."
                action={project ? "New Thread" : undefined}
                hint="⌘N"
                onAction={() => void createThread()}
              />
            ) : messages.length === 0 ? (
              <EmptyState title={thread.title} body="No messages yet. Ask anything about this project below." />
            ) : (
              <div className="messages">
                {messages.map((m) => (
                  <MessageItem key={m.id} message={m} />
                ))}
                {sending && <div className="message message-activity">Working…</div>}
              </div>
            )}
          </div>
          {project && <Composer />}
        </div>
        {project && overviewOpen && <Overview />}
      </div>
    </main>
  );
}

function MessageItem({ message }: { message: Message }) {
  if (message.role === "user") {
    return (
      <div className="message message-user">
        <div className="bubble">{message.text}</div>
      </div>
    );
  }
  return <div className={`message message-${message.role}`}>{message.text}</div>;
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
