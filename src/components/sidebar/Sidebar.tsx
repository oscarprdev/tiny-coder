import { useMemo, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  Ellipsis,
  Folder,
  FolderOpen,
  FolderPlus,
  PanelLeft,
  Pencil,
  Plus,
  Search,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { revealInFinder } from "../../lib/commands";
import type { Project, ThreadSummary } from "../../lib/types";
import { reportError } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";

export function Sidebar() {
  const projects = useWorkspace((s) => s.projects);
  const threads = useWorkspace((s) => s.threads);
  const openProject = useWorkspace((s) => s.openProject);
  const createThread = useWorkspace((s) => s.createThread);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const search = useUi((s) => s.search);
  const setSearch = useUi((s) => s.setSearch);
  const showDone = useUi((s) => s.showDone);
  const toggleShowDone = useUi((s) => s.toggleShowDone);

  const doneCount = threads.filter((t) => t.status === "done").length;
  const query = search?.trim().toLowerCase() ?? "";

  const visible = useMemo(() => {
    const byProject = new Map<string, ThreadSummary[]>();
    for (const t of threads) {
      if ((t.status === "done") !== showDone) continue;
      if (query && !t.title.toLowerCase().includes(query)) continue;
      const list = byProject.get(t.projectId) ?? [];
      list.push(t);
      byProject.set(t.projectId, list);
    }
    for (const list of byProject.values()) list.sort((a, b) => b.updatedAt - a.updatedAt);
    return byProject;
  }, [threads, showDone, query]);

  const shownProjects = query
    ? projects.filter((p) => p.name.toLowerCase().includes(query) || (visible.get(p.id)?.length ?? 0) > 0)
    : projects;

  return (
    <aside className="sidebar">
      <div className="sidebar-header" data-tauri-drag-region>
        <div className="traffic-light-space" data-tauri-drag-region />
        <IconButton label="Hide sidebar (⌘B)" onClick={toggleSidebar}>
          <PanelLeft size={16} />
        </IconButton>
        <div className="flex-1" data-tauri-drag-region />
        <IconButton label="Search threads" active={search !== null} onClick={() => setSearch(search === null ? "" : null)}>
          <Search size={16} />
        </IconButton>
        <IconButton label="New thread (⌘N)" disabled={projects.length === 0} onClick={() => void createThread()}>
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
          <IconButton label="Close search" size="sm" onClick={() => setSearch(null)}>
            <X size={13} />
          </IconButton>
        </div>
      )}

      <div className="sidebar-scroll">
        <div className="sidebar-section-title">
          <span>{showDone ? "Done" : "Projects"}</span>
          <IconButton label="Open project (⌘O)" size="sm" onClick={() => void openProject()}>
            <FolderPlus size={14} />
          </IconButton>
        </div>

        {projects.length === 0 ? (
          <button type="button" className="sidebar-empty" onClick={() => void openProject()}>
            <FolderOpen size={16} />
            <span>Open a project folder</span>
          </button>
        ) : (
          shownProjects.map((project) => (
            <ProjectGroup
              key={project.id}
              project={project}
              threads={visible.get(project.id) ?? []}
              forceOpen={query.length > 0 || showDone}
            />
          ))
        )}
      </div>

      <div className="sidebar-footer">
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

function ProjectGroup({ project, threads, forceOpen }: { project: Project; threads: ThreadSummary[]; forceOpen: boolean }) {
  const expanded = useWorkspace((s) => s.expanded[project.id] ?? false);
  const isActive = useWorkspace((s) => s.activeProjectId === project.id && s.activeThreadId === null);
  const toggleProject = useWorkspace((s) => s.toggleProject);
  const selectProject = useWorkspace((s) => s.selectProject);
  const createThread = useWorkspace((s) => s.createThread);
  const removeProject = useWorkspace((s) => s.removeProject);
  const activeCount = useWorkspace((s) => s.threads.filter((t) => t.projectId === project.id && t.status === "active").length);
  const menu = useMenuAnchor();
  const open = expanded || forceOpen;

  return (
    <div className="project-group">
      <div
        className={`sidebar-row project-row${isActive ? " is-selected" : ""}`}
        onClick={() => {
          selectProject(project.id);
          toggleProject(project.id);
        }}
        onContextMenu={(e) => menu.openAt(e, "pointer")}
        title={project.path}
      >
        {open ? <FolderOpen size={16} className="row-icon" /> : <Folder size={16} className="row-icon" />}
        <span className="row-label">{project.name}</span>
        {!open && activeCount > 0 ? <span className="row-count">{activeCount}</span> : null}
        <div className="row-actions">
          <IconButton label="Project actions" size="sm" onClick={(e) => menu.openAt(e)}>
            <Ellipsis size={14} />
          </IconButton>
          <IconButton
            label={`New thread in ${project.name}`}
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              void createThread(project.id);
            }}
          >
            <Plus size={14} />
          </IconButton>
        </div>
      </div>

      {open && threads.map((thread) => <ThreadRow key={thread.id} thread={thread} />)}

      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={menu.close}>
          <MenuItem
            icon={<SquarePen size={14} />}
            label="New thread"
            onSelect={() => {
              menu.close();
              void createThread(project.id);
            }}
          />
          <MenuItem
            icon={<FolderOpen size={14} />}
            label="Reveal in Finder"
            onSelect={() => {
              menu.close();
              revealInFinder(project.id, "").catch(reportError);
            }}
          />
          <MenuSeparator />
          <MenuItem
            icon={<Trash2 size={14} />}
            label="Remove from sidebar"
            danger
            onSelect={() => {
              menu.close();
              void removeProject(project.id);
            }}
          />
        </Menu>
      )}
    </div>
  );
}

function ThreadRow({ thread }: { thread: ThreadSummary }) {
  const isActive = useWorkspace((s) => s.activeThreadId === thread.id);
  const sending = useWorkspace((s) => s.sending[thread.id] ?? false);
  const selectThread = useWorkspace((s) => s.selectThread);
  const renameThread = useWorkspace((s) => s.renameThread);
  const setThreadStatus = useWorkspace((s) => s.setThreadStatus);
  const deleteThread = useWorkspace((s) => s.deleteThread);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const menu = useMenuAnchor();
  const done = thread.status === "done";

  const commitRename = (value: string) => {
    setEditing(false);
    const title = value.trim();
    if (title && title !== thread.title) void renameThread(thread.id, title);
  };

  const closeMenu = () => {
    menu.close();
    setConfirmDelete(false);
  };

  return (
    <>
      <div
        className={`sidebar-row thread-row${isActive ? " is-selected" : ""}${done ? " is-done" : ""}`}
        onClick={() => void selectThread(thread.id)}
        onDoubleClick={() => setEditing(true)}
        onContextMenu={(e) => menu.openAt(e, "pointer")}
      >
        {editing ? (
          <input
            ref={inputRef}
            className="row-input"
            autoFocus
            defaultValue={thread.title}
            onClick={(e) => e.stopPropagation()}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => commitRename(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRename(e.currentTarget.value);
              if (e.key === "Escape") setEditing(false);
            }}
          />
        ) : (
          <span className="row-label">{thread.title}</span>
        )}
        {sending ? <span className="spinner-dot" aria-label="Working" /> : null}
        {!editing && (
          <div className="row-actions">
            <IconButton
              label={done ? "Move back to active" : "Mark as done"}
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                void setThreadStatus(thread.id, done ? "active" : "done");
              }}
            >
              {done ? <ArchiveRestore size={14} /> : <Archive size={14} />}
            </IconButton>
            <IconButton label="Thread actions" size="sm" onClick={(e) => menu.openAt(e)}>
              <Ellipsis size={14} />
            </IconButton>
          </div>
        )}
      </div>

      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={closeMenu}>
          <MenuItem
            icon={<Pencil size={14} />}
            label="Rename"
            onSelect={() => {
              closeMenu();
              setEditing(true);
            }}
          />
          <MenuItem
            icon={done ? <ArchiveRestore size={14} /> : <Archive size={14} />}
            label={done ? "Move back to active" : "Mark as done"}
            onSelect={() => {
              closeMenu();
              void setThreadStatus(thread.id, done ? "active" : "done");
            }}
          />
          <MenuSeparator />
          <MenuItem
            icon={<Trash2 size={14} />}
            label={confirmDelete ? "Click again to delete" : "Delete thread"}
            danger
            onSelect={() => {
              if (!confirmDelete) return setConfirmDelete(true);
              closeMenu();
              void deleteThread(thread.id);
            }}
          />
        </Menu>
      )}
    </>
  );
}
