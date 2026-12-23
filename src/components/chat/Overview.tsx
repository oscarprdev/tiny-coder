import { useEffect } from "react";
import { ChevronDown, CodeXml, FolderTree, GitBranch, SquareTerminal } from "lucide-react";
import { isNotRepo, useGit, useGitProject } from "../../store/git";
import { useShortcutLabel } from "../../store/shortcuts";
import { useUi, type PanelTab } from "../../store/ui";
import { useActiveProject, useActiveRoot, useActiveWorktree } from "../../store/workspace";
import { BranchMenu } from "../panel/BranchMenu";
import { HoverList } from "../ui/HoverList";
import { RollingNumber } from "../ui/RollingNumber";
import { OverviewRow } from "./OverviewParts";
import { PullRequests } from "./PullRequests";
import { QuickActions } from "./QuickActions";

/** The "On <project>" column next to the chat: the branch picker and quick jumps into the side panel. */
export function Overview() {
  const project = useActiveProject();
  const worktree = useActiveWorktree();
  const root = useActiveRoot();
  const git = useGitProject(root?.id);
  const refresh = useGit((s) => s.refresh);
  const openPanel = useUi((s) => s.openPanel);
  const panelOpen = useUi((s) => s.panelOpen);
  const panelTab = useUi((s) => s.panelTab);
  const changesKey = useShortcutLabel("toggleChanges");
  const filesKey = useShortcutLabel("toggleFiles");
  const terminalKey = useShortcutLabel("toggleTerminal");

  useEffect(() => {
    if (root && !git.loadedAt) void refresh(root.id);
  }, [root, git.loadedAt, refresh]);

  if (!project || !root) return null;

  const isOn = (tab: PanelTab) => panelOpen && panelTab === tab;
  const notRepo = isNotRepo(git);

  return (
    <aside className="overview" aria-label="Project overview">
      <div className="overview-title">
        On {project.name}
        {worktree ? ` · ${worktree.name}` : ""}
      </div>
      <HoverList className="overview-list">
        {notRepo ? (
          <div className="overview-row is-static">
            <GitBranch size={15} />
            <span className="truncate text-2">No git</span>
          </div>
        ) : (
          <BranchMenu
            projectId={root.id}
            git={git}
            renderTrigger={({ label, disabled, onClick }) => (
              <button type="button" className="overview-row hover-item" disabled={disabled} onClick={onClick} title="Branch">
                <GitBranch size={15} />
                <span className="truncate">{git.overview ? label : "…"}</span>
                <ChevronDown size={13} className="overview-caret" />
              </button>
            )}
          />
        )}
        <OverviewRow
          Icon={CodeXml}
          label="Changes"
          on={isOn("changes")}
          shortcut={changesKey}
          disabledReason={notRepo ? "Requires a git repository" : undefined}
          onClick={() => openPanel("changes")}
        >
          {git.additions + git.deletions > 0 && (
            <span className="overview-stat" key={root.id}>
              <span className="add">
                +<RollingNumber value={git.additions} />
              </span>{" "}
              <span className="del">
                −<RollingNumber value={git.deletions} />
              </span>
            </span>
          )}
        </OverviewRow>
        <OverviewRow Icon={FolderTree} label="Files" on={isOn("files")} shortcut={filesKey} onClick={() => openPanel("files")} />
        <OverviewRow
          Icon={SquareTerminal}
          label="Terminal"
          on={isOn("terminal")}
          shortcut={terminalKey}
          onClick={() => openPanel("terminal")}
        />
        <QuickActions projectId={project.id} worktreeId={worktree?.id ?? null} />
      </HoverList>
      {!notRepo && <PullRequests rootId={root.id} />}
    </aside>
  );
}
