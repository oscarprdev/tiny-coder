import { useMemo, useState } from "react";
import {
  Ellipsis,
  Folder,
  FolderOpen,
  GitBranchPlus,
  PanelLeft,
  Plus,
  Search,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { prepareWorktree, revealInFinder } from "../../lib/commands";
import { PROVIDER_IDS } from "../../lib/providers";
import type { Project, ThreadSummary } from "../../lib/types";
import { planLabel, useAi } from "../../store/ai";
import { useGit } from "../../store/git";
import { initials, useProfile } from "../../store/profile";
import { reportError } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { useShortcutLabel } from "../../store/shortcuts";
import { useWorkspace } from "../../store/workspace";
import { Button } from "../ui/Button";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuLabel, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { useTooltip } from "../ui/Tooltip";
import { type Reorder, useReorder } from "../../lib/useReorder";
import { sortBy, useOrder } from "../../store/order";
import { AutomationsRow } from "./AutomationsRow";
import { BotsRow } from "./BotsRow";
import { treeThreads } from "../../lib/bots";
import { useBots } from "../../store/bots";
import { CheckoutThreads, MergedMark, TreeCollapse, useFolderBranch, WorktreeGroup } from "./CheckoutTree";
import { useRowTooltip } from "./useRowTooltip";

export function Sidebar() {
  const projects = useWorkspace((s) => s.projects);
  const allThreads = useWorkspace((s) => s.threads);
  const bots = useBots((s) => s.list);
  const threads = useMemo(() => treeThreads(allThreads, bots), [allThreads, bots]);
  const openProject = useWorkspace((s) => s.openProject);
  const createThread = useWorkspace((s) => s.createThread);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const sidebarKey = useShortcutLabel("toggleSidebar");
  const newThreadKey = useShortcutLabel("newThread");
  const openProjectKey = useShortcutLabel("openProject");
  const emptyTip = useTooltip("Open project", openProjectKey);
  const search = useUi((s) => s.search);
  const setSearch = useUi((s) => s.setSearch);

  const query = search?.trim().toLowerCase() ?? "";

  // Visible threads per checkout (a worktree id, else the project id), newest first.
  const { visible, projectsWithThreads } = useMemo(() => {
    const visible = new Map<string, ThreadSummary[]>();
    const projectsWithThreads = new Set<string>();
    for (const t of threads) {
      if (query && !t.title.toLowerCase().includes(query)) continue;
      const root = t.worktreeId ?? t.projectId;
      visible.set(root, [...(visible.get(root) ?? []), t]);
      projectsWithThreads.add(t.projectId);
    }
    for (const list of visible.values()) list.sort((a, b) => b.updatedAt - a.updatedAt);
    return { visible, projectsWithThreads };
  }, [threads, query]);

  const savedProjects = useOrder((s) => s.projects);
  const setProjectOrder = useOrder((s) => s.setProjects);
  const shownProjects = useMemo(
    () =>
      sortBy(
        query ? projects.filter((p) => p.name.toLowerCase().includes(query) || projectsWithThreads.has(p.id)) : projects,
        savedProjects,
        false,
      ),
    [projects, query, projectsWithThreads, savedProjects],
  );
  // Projects move as blocks, with their threads and worktrees; not while searching.
  const projectReorder = useReorder(
    shownProjects.map((p) => p.id),
    setProjectOrder,
    query.length === 0,
  );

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
        {/* Not a thread, so a search of threads leaves it out. */}
        {!query && <AutomationsRow />}
        {!query && <BotsRow />}
        <div className="sidebar-section-title">
          <span>Projects</span>
          <IconButton label="Open project" shortcut={openProjectKey} size="sm" onClick={() => void openProject()}>
            <Plus size={14} />
          </IconButton>
        </div>

        {projects.length === 0 ? (
          <>
            <button type="button" className="sidebar-empty" onClick={() => void openProject()} {...emptyTip.handlers}>
              <FolderOpen size={16} />
              <span>Open a project</span>
            </button>
            {emptyTip.tooltip}
          </>
        ) : (
          shownProjects.map((project) => (
            <ProjectGroup
              key={project.id}
              project={project}
              visible={visible}
              query={query}
              forceOpen={query.length > 0}
              reorder={projectReorder}
            />
          ))
        )}
      </HoverList>

      <div className="sidebar-footer">
        <ProfileRow />
      </div>
    </aside>
  );
}

/** The user's avatar, name and plan; opens Settings. */
function ProfileRow() {
  const profile = useProfile((s) => s.profile);
  // The first provider's that says one.
  const plan = useAi((s) => planLabel(PROVIDER_IDS.map((id) => s.providers[id].status?.plan).find(Boolean) ?? null));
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
  /** The project list, which this project moves in as a block. */
  reorder: Reorder;
}

function ProjectGroup({ project, visible, query, forceOpen, reorder }: ProjectGroupProps) {
  const expanded = useWorkspace((s) => s.expanded[project.id] ?? false);
  const inThreadView = useUi((s) => s.mainView === "thread");
  const isActive =
    useWorkspace((s) => s.activeProjectId === project.id && s.activeWorktreeId === null && s.activeThreadId === null) && inThreadView;
  const toggleProject = useWorkspace((s) => s.toggleProject);
  const selectProject = useWorkspace((s) => s.selectProject);
  const createThread = useWorkspace((s) => s.createThread);
  const createWorktree = useWorkspace((s) => s.createWorktree);
  const removeProject = useWorkspace((s) => s.removeProject);
  const allWorktrees = useWorkspace((s) => s.worktrees);
  const bots = useBots((s) => s.list);
  const threadCount = useWorkspace((s) => treeThreads(s.threads, bots).filter((t) => t.projectId === project.id).length);
  const noGit = useGit((s) => s.byProject[project.id]?.error?.kind === "notGitRepo");
  const branch = useFolderBranch(project.id);
  // ⌘N starts a thread in the active folder, so only that folder's menu names it.
  const isActiveFolder = useWorkspace((s) => s.activeProjectId === project.id && s.activeWorktreeId === null);
  const newThreadKey = useShortcutLabel("newThread");
  const menu = useMenuAnchor();
  const tip = useRowTooltip(branch ?? project.path, menu.anchor !== null);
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
  // A project's worktrees move among themselves, after its own threads, never between them.
  const savedWorktrees = useOrder((s) => s.worktrees[project.id]);
  const setWorktreeOrder = useOrder((s) => s.setWorktrees);
  const orderedWorktrees = useMemo(() => sortBy(worktrees, savedWorktrees, false), [worktrees, savedWorktrees]);
  const worktreeReorder = useReorder(
    orderedWorktrees.map((w) => w.id),
    (ids) => setWorktreeOrder(project.id, ids),
    query.length === 0,
  );
  const ownThreads = visible.get(project.id) ?? [];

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
    // The new worktree starts with a thread, and that thread is the one that opens.
    if (worktree) await createThread({ projectId: project.id, worktreeId: worktree.id });
    setBusy(false);
    if (worktree) closeMenu();
  };

  return (
    <div ref={reorder.register(project.id)} className={`project-group${reorder.classes(project.id)}`}>
      <div
        className={`sidebar-row hover-item project-row${isActive ? " is-selected" : ""}`}
        {...reorder.grab(project.id)}
        {...tip.row}
        onClick={() => {
          selectProject(project.id);
          toggleProject(project.id);
        }}
        onContextMenu={(e) => menu.openAt(e, "pointer")}
      >
        {open ? <FolderOpen size={16} className="row-icon" /> : <Folder size={16} className="row-icon" />}
        <span className="row-label">{project.name}</span>
        {branch ? <span className="row-branch">{branch}</span> : null}
        {!open && threadCount > 0 ? <span className="row-count">{threadCount}</span> : null}
        <MergedMark rootId={project.id} />
        <div className="row-actions" {...tip.actions}>
          <IconButton label="More" size="sm" onClick={(e) => menu.openAt(e)}>
            <Ellipsis size={14} />
          </IconButton>
        </div>
      </div>
      {tip.tooltip}

      <TreeCollapse open={open}>
        <div className="tree">
          <CheckoutThreads
            rootId={project.id}
            branch={branch}
            threads={ownThreads}
            depth={0}
            reorderable={query.length === 0}
          />
          {orderedWorktrees.map((worktree, i) => (
            <WorktreeGroup
              key={worktree.id}
              worktree={worktree}
              threads={visible.get(worktree.id) ?? []}
              forceOpen={forceOpen}
              reorder={worktreeReorder}
              index={ownThreads.length + i}
              reorderable={query.length === 0}
            />
          ))}
        </div>
      </TreeCollapse>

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
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="off"
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void submitWorktree()}
                />
              </div>
              <div className="menu-actions">
                <Button className="btn btn-sm btn-primary" busy={busy} disabled={!name.trim()} onClick={() => void submitWorktree()}>
                  Create
                </Button>
              </div>
            </>
          ) : (
            <>
              <MenuItem
                icon={<SquarePen size={14} />}
                label="New thread"
                shortcut={isActiveFolder ? newThreadKey : undefined}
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
                onSelect={() => {
                  setNaming(true);
                  // Only a head start: creating it fetches again if this one failed.
                  prepareWorktree(project.id).catch(() => {});
                }}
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
