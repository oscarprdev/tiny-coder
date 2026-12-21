import { useEffect } from "react";
import { ChevronDown, CodeXml, FolderTree, GitBranch, SquareTerminal } from "lucide-react";
import { useGit, useGitProject } from "../../store/git";
import { useUi, type PanelTab } from "../../store/ui";
import { useActiveProject } from "../../store/workspace";
import { BranchMenu } from "../panel/BranchMenu";
import { HoverList } from "../ui/HoverList";

/** The "On <project>" column next to the chat: the branch picker and quick jumps into the side panel. */
export function Overview() {
  const project = useActiveProject();
  const git = useGitProject(project?.id);
  const refresh = useGit((s) => s.refresh);
  const openPanel = useUi((s) => s.openPanel);
  const panelOpen = useUi((s) => s.panelOpen);
  const panelTab = useUi((s) => s.panelTab);

  useEffect(() => {
    if (project && !git.loadedAt) void refresh(project.id);
  }, [project, git.loadedAt, refresh]);

  if (!project) return null;

  const isOn = (tab: PanelTab) => panelOpen && panelTab === tab;
  const notRepo = git.error?.kind === "notGitRepo";

  return (
    <aside className="overview" aria-label="Project overview">
      <div className="overview-title">On {project.name}</div>
      <HoverList className="overview-list">
        {notRepo ? (
          <div className="overview-row is-static">
            <GitBranch size={15} />
            <span className="truncate text-2">No git</span>
          </div>
        ) : (
          <BranchMenu
            projectId={project.id}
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
        <button
          type="button"
          className={`overview-row hover-item${isOn("changes") ? " is-on" : ""}`}
          onClick={() => openPanel("changes")}
        >
          <CodeXml size={15} />
          <span>Changes</span>
          {git.additions + git.deletions > 0 && (
            <span className="overview-stat">
              <span className="add">+{git.additions}</span> <span className="del">−{git.deletions}</span>
            </span>
          )}
        </button>
        <button type="button" className={`overview-row hover-item${isOn("files") ? " is-on" : ""}`} onClick={() => openPanel("files")}>
          <FolderTree size={15} />
          <span>Files</span>
        </button>
        <button
          type="button"
          className={`overview-row hover-item${isOn("terminal") ? " is-on" : ""}`}
          onClick={() => openPanel("terminal")}
        >
          <SquareTerminal size={15} />
          <span>Terminal</span>
        </button>
      </HoverList>
    </aside>
  );
}
