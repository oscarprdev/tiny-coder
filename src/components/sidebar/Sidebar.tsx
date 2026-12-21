import { useMemo, useState } from "react";
import {
  ChevronRight,
  Ellipsis,
  FolderOpen,
  FolderPlus,
  GitBranchPlus,
  PanelLeft,
  Plus,
  Search,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { revealInFinder } from "../../lib/commands";
import type { Project, ThreadSummary } from "../../lib/types";
import { planLabel, useAi } from "../../store/ai";
import { isNotRepo, useGitProject } from "../../store/git";
import { initials, useProfile } from "../../store/profile";
import { reportError } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { useShortcutLabel } from "../../store/shortcuts";
import { useWorkspace } from "../../store/workspace";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuLabel, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { useTooltip } from "../ui/Tooltip";
import { CheckoutThreads, WorktreeGroup } from "./CheckoutTree";

export function Sidebar() {
  const projects = useWorkspace((s) => s.projects);
  const threads = useWorkspace((s) => s.threads);
  const openProject = useWorkspace((s) => s.openProject);
  const createThread = useWorkspace((s) => s.createThread);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const sidebarKey = useShortcutLabel("toggleSidebar");
  const newThreadKey = useShortcutLabel("newThread");
  const openProjectKey = useShortcutLabel("openProject");
  const search = useUi((s) => s.search);
  const setSearch = useUi((s) => s.setSearch);
  const showDone = useUi((s) => s.showDone);
  const toggleShowDone = useUi((s) => s.toggleShowDone);

  const doneCount = threads.filter((t) => t.status === "done").length;
  const query = search?.trim().toLowerCase() ?? "";

  // Visible threads per checkout (a worktree id, else the project id), newest first.
  const { visible, projectsWithThreads } = useMemo(() => {
    const visible = new Map<string, ThreadSummary[]>();
    const projectsWithThreads = new Set<string>();
    for (const t of threads) {
      if ((t.status === "done") !== showDone) continue;
      if (query && !t.title.toLowerCase().includes(query)) continue;
      const root = t.worktreeId ?? t.projectId;
      visible.set(root, [...(visible.get(root) ?? []), t]);
      projectsWithThreads.add(t.projectId);
    }
    for (const list of visible.values()) list.sort((a, b) => b.updatedAt - a.updatedAt);
    return { visible, projectsWithThreads };
  }, [threads, showDone, query]);

  const shownProjects = query
    ? projects.filter((p) => p.name.toLowerCase().includes(query) || projectsWithThreads.has(p.id))
    : projects;

  return (
    <aside className="sidebar">
      <div className="sidebar-header" data-tauri-drag-region>
        <div className="traffic-light-space" data-tauri-drag-region />
        <IconButton label="Hide sidebar" shortcut={sidebarKey} onClick={toggleSidebar}>
          <PanelLeft size={16} />
        </IconButton>
        <div className="flex-1" data-tauri-drag-region />
        <IconButton label="Search threads" active={search !== null} onClick={() => setSearch(search === null ? "" : null)}>
          <Search size={16} />
        </IconButton>
        <IconButton label="New thread" shortcut={newThreadKey} disabled={projects.length === 0} onClick={() => void createThread()}>
          <SquarePen size={16} />
        </IconButton>
      </div>

      {search !== null && (
        <div className="sidebar-search">
          <Search size={14} className="text-3" />
          <input
            autoFocus
            value={search}
            placeholder="Search threads"
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setSearch(null)}
          />
          <IconButton label="Close" size="sm" onClick={() => setSearch(null)}>
            <X size={13} />
          </IconButton>
        </div>
      )}

      <HoverList className="sidebar-scroll">
        <div className="sidebar-section-title">
          <span>{showDone ? "Done" : "Projects"}</span>
          <IconButton label="Open project" shortcut={openProjectKey} size="sm" onClick={() => void openProject()}>
            <FolderPlus size={14} />
          </IconButton>
        </div>

        {projects.length === 0 ? (
          <button type="button" className="sidebar-empty" onClick={() => void openProject()}>
            <FolderOpen size={16} />
            <span>Open a project</span>
          </button>
        ) : (
          shownProjects.map((project) => (
            <ProjectGroup
              key={project.id}
              project={project}
              visible={visible}
              query={query}
              forceOpen={query.length > 0 || showDone}
            />
          ))
        )}
      </HoverList>

      <div className="sidebar-footer">
        <ProfileRow />
        <button
          type="button"
          className={`sidebar-footer-btn${showDone ? " is-active" : ""}`}
          onClick={toggleShowDone}
          aria-pressed={showDone}
        >
          <span>Done</span>
          <span className="count">{doneCount}</span>
        </button>
      </div>
    </aside>
  );
}

/** The user's avatar, name and plan; opens Settings. */
function ProfileRow() {
  const profile = useProfile((s) => s.profile);
  const plan = useAi((s) => (s.status?.state === "connected" ? planLabel(s.status.plan) : null));
  const openSettings = useUi((s) => s.openSettings);
  const tip = useTooltip("Settings", useShortcutLabel("settings"));
  const name = profile?.name ?? "Default user";

  return (
    <>
      <button type="button" className="profile-row" aria-label="Settings" onClick={() => openSettings()} {...tip.handlers}>
        <span className="avatar" aria-hidden>
          {initials(name)}
        </span>
        <span className="profile-name">{name}</span>
        {plan ? <span className="badge">{plan}</span> : null}
      </button>
      {tip.tooltip}
    </>
  );
}

interface ProjectGroupProps {
  project: Project;
  visible: Map<string, ThreadSummary[]>;
  query: string;
  forceOpen: boolean;
}

function ProjectGroup({ project, visible, query, forceOpen }: ProjectGroupProps) {
  const expanded = useWorkspace((s) => s.expanded[project.id] ?? false);
  const isActive = useWorkspace((s) => s.activeProjectId === project.id && s.activeWorktreeId === null && s.activeThreadId === null);
  const toggleProject = useWorkspace((s) => s.toggleProject);
  const selectProject = useWorkspace((s) => s.selectProject);
  const createThread = useWorkspace((s) => s.createThread);
  const createWorktree = useWorkspace((s) => s.createWorktree);
  const removeProject = useWorkspace((s) => s.removeProject);
  const allWorktrees = useWorkspace((s) => s.worktrees);
  const activeCount = useWorkspace((s) => s.threads.filter((t) => t.projectId === project.id && t.status === "active").length);
  const noGit = isNotRepo(useGitProject(project.id));
  const menu = useMenuAnchor();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const open = expanded || forceOpen;

  const worktrees = useMemo(
    () =>
      allWorktrees.filter(
        (w) =>
          w.projectId === project.id &&
          (!forceOpen || visible.has(w.id) || (query.length > 0 && w.name.toLowerCase().includes(query))),
      ),
    [allWorktrees, project.id, forceOpen, visible, query],
  );

  const closeMenu = () => {
    menu.close();
    setNaming(false);
    setName("");
  };

  const submitWorktree = async () => {
    const branch = name.trim();
    if (!branch || busy) return;
    setBusy(true);
    const worktree = await createWorktree(project.id, branch);
    setBusy(false);
    if (worktree) closeMenu();
  };

  return (
    <div className="project-group">
      <div
        className={`sidebar-row hover-item project-row${isActive ? " is-selected" : ""}`}
        onClick={() => {
          selectProject(project.id);
          toggleProject(project.id);
        }}
        onContextMenu={(e) => menu.openAt(e, "pointer")}
        title={project.path}
      >
        <ChevronRight size={16} className={`row-icon chevron${open ? " is-open" : ""}`} />
        <span className="row-label">{project.name}</span>
        {!open && activeCount > 0 ? <span className="row-count">{activeCount}</span> : null}
        <div className="row-actions">
          <IconButton label="More" size="sm" onClick={(e) => menu.openAt(e)}>
            <Ellipsis size={14} />
          </IconButton>
          <IconButton
            label={noGit ? "New worktree (requires a git repository)" : "New worktree"}
            size="sm"
            aria-disabled={noGit}
            onClick={(e) => {
              if (noGit) return e.stopPropagation();
              setNaming(true);
              menu.openAt(e);
            }}
          >
            <GitBranchPlus size={14} />
          </IconButton>
          <IconButton
            label="New thread"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              void createThread({ projectId: project.id });
            }}
          >
            <Plus size={14} />
          </IconButton>
        </div>
      </div>

      {open && (
        <div className="tree">
          <CheckoutThreads
            projectId={project.id}
            worktreeId={null}
            threads={visible.get(project.id) ?? []}
            depth={0}
          />
          {worktrees.map((worktree) => (
            <WorktreeGroup key={worktree.id} worktree={worktree} threads={visible.get(worktree.id) ?? []} forceOpen={forceOpen} />
          ))}
        </div>
      )}

      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={closeMenu} width={naming ? 260 : 220}>
          {naming ? (
            <>
              <MenuLabel>New worktree</MenuLabel>
              <div className="menu-input">
                <input
                  autoFocus
                  value={name}
                  disabled={busy}
                  placeholder="Branch name"
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void submitWorktree()}
                />
              </div>
              <div className="menu-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={!name.trim() || busy}
                  onClick={() => void submitWorktree()}
                >
                  Create
                </button>
              </div>
            </>
          ) : (
            <>
              <MenuItem
                icon={<SquarePen size={14} />}
                label="New thread"
                onSelect={() => {
                  closeMenu();
                  void createThread({ projectId: project.id });
                }}
              />
              <MenuItem
                icon={<GitBranchPlus size={14} />}
                label="New worktree"
                hint={noGit ? "Needs git" : undefined}
                disabled={noGit}
                onSelect={() => setNaming(true)}
              />
              <MenuItem
                icon={<FolderOpen size={14} />}
                label="Show in Finder"
                onSelect={() => {
                  closeMenu();
                  revealInFinder(project.id, "").catch(reportError);
                }}
              />
              <MenuSeparator />
              <MenuItem
                icon={<Trash2 size={14} />}
                label="Remove"
                danger
                onSelect={() => {
                  closeMenu();
                  void removeProject(project.id);
                }}
              />
            </>
          )}
        </Menu>
      )}
    </div>
  );
}
