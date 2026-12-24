import { FolderOpen } from "lucide-react";
import { useUi } from "../../store/ui";
import { useShortcutLabel } from "../../store/shortcuts";
import { isWorking, useActiveProject, useActiveRoot, useActiveThread, useWorkspace } from "../../store/workspace";
import { usePullsSync } from "../pulls/usePullsSync";
import { HiddenSidebarButtons } from "../sidebar/HiddenSidebarButtons";
import { Chat } from "./Chat";
import { FreshThreadCard } from "./FreshThreadCard";
import { GitIsland } from "./GitIsland";
import { Overview } from "./Overview";
import { OverviewButtons, OverviewSlot } from "./OverviewParts";

export function ChatView() {
  const project = useActiveProject();
  const root = useActiveRoot();
  const thread = useActiveThread();
  const projectCount = useWorkspace((s) => s.projects.length);
  const loaded = useWorkspace((s) => s.loaded);
  const working = useWorkspace((s) => (thread ? isWorking(s, thread.id) : false));
  usePullsSync(root?.id ?? null, working);
  const openProject = useWorkspace((s) => s.openProject);
  const panelOpen = useUi((s) => s.panelOpen);
  const openProjectKey = useShortcutLabel("openProject");

  const instead = !loaded ? null : projectCount === 0 ? (
    <EmptyState
      title="Open a project"
      body="Pick a folder with code."
      action="Open Project"
      hint={openProjectKey}
      onAction={() => void openProject()}
    />
  ) : !project ? (
    <EmptyState title="Pick a project" body="Describe what to build or fix." />
  ) : undefined;

  return (
    <main className="chat">
      <header className="chat-topbar" data-tauri-drag-region>
        <HiddenSidebarButtons />
        {project && (
          <div className="chat-title" data-tauri-drag-region>
            <span data-tauri-drag-region>{thread ? thread.title : project.name}</span>
            {thread && <span className="text-3" data-tauri-drag-region>{project.name}</span>}
          </div>
        )}
        <div className="flex-1" data-tauri-drag-region />
        {project && <OverviewButtons panelOpen={panelOpen} />}
      </header>

      <div className="chat-body">
        <Chat
          greeting={project ? `What should we build in ${root?.name ?? project.name}?` : null}
          instead={instead}
          idle={(messages) =>
            thread &&
            root && (
              <GitIsland key={`git-${thread.id}`} rootId={root.id} thread={thread} messages={messages}>
                <FreshThreadCard rootId={root.id} projectId={thread.projectId} />
              </GitIsland>
            )
          }
        />
        {project && (
          <OverviewSlot>
            <Overview />
          </OverviewSlot>
        )}
      </div>
    </main>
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
