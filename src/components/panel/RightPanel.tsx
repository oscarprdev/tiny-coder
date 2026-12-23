import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from "react";
import { CodeXml, FolderTree, Maximize2, Minimize2, PanelRight, Plus, SquareTerminal } from "lucide-react";
import { isNotRepo, useGit, useGitProject } from "../../store/git";
import { useUi, type PanelTab } from "../../store/ui";
import { useShortcutLabel } from "../../store/shortcuts";
import { useActiveRoot } from "../../store/workspace";
import { ErrorBoundary } from "../ui/ErrorBoundary";
import { IconButton } from "../ui/IconButton";
import { useTooltip } from "../ui/Tooltip";
import { ChangesView } from "./ChangesView";

// xterm and the file tree stay out of startup and load right after it, so their first use does not wait.
const loadFiles = () => import("./FilesView").then((m) => ({ default: m.FilesView }));
const loadTerminal = () => import("./TerminalView").then((m) => ({ default: m.TerminalView }));
const FilesView = lazy(loadFiles);
const TerminalView = lazy(loadTerminal);
const PRELOAD_MS = 1500;

const TABS: { id: PanelTab; label: string; icon: React.ReactNode }[] = [
  { id: "changes", label: "Changes", icon: <CodeXml size={15} /> },
  { id: "files", label: "Files", icon: <FolderTree size={15} /> },
  { id: "terminal", label: "Terminal", icon: <SquareTerminal size={15} /> },
];

/**
 * Branch, changes, files and terminal. It stays mounted while hidden so
 * running terminals keep their shell and scrollback, and slides open and closed.
 */
export function RightPanel() {
  const project = useActiveRoot();
  const git = useGitProject(project?.id);
  const noGit = isNotRepo(git);
  const panelOpen = useUi((s) => s.panelOpen);
  // Shut beside another view, with `panelOpen` left as it is so coming back restores it.
  const beside = useUi((s) => s.mainView === "thread");
  const expanded = useUi((s) => s.panelExpanded);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const width = useUi((s) => s.panelWidth);
  const tab = useUi((s) => s.panelTab);
  const openPanel = useUi((s) => s.openPanel);
  const togglePanel = useUi((s) => s.togglePanel);
  const panelKey = useShortcutLabel("togglePanel");
  const tabKeys: Record<PanelTab, string> = {
    changes: useShortcutLabel("toggleChanges"),
    files: useShortcutLabel("toggleFiles"),
    terminal: useShortcutLabel("toggleTerminal"),
  };
  const toggleExpanded = useUi((s) => s.toggleExpanded);
  const addTerminal = useUi((s) => s.addTerminal);
  const refresh = useGit((s) => s.refresh);
  const hasTerminals = useUi((s) => s.terminals.length > 0);

  useEffect(() => {
    // A failed preload is no problem: opening the tab tries again and reports it.
    const timer = window.setTimeout(() => void Promise.allSettled([loadFiles(), loadTerminal()]), PRELOAD_MS);
    return () => window.clearTimeout(timer);
  }, []);

  // Fresh git state when the project changes or the Changes tab is shown.
  useEffect(() => {
    if (project && panelOpen && tab === "changes") void refresh(project.id);
  }, [project, panelOpen, tab, refresh]);

  // Changes needs a repository; fall back to Files when the active folder has none.
  useEffect(() => {
    if (noGit && tab === "changes") useUi.setState({ panelTab: "files" });
  }, [noGit, tab]);

  // Keep the active tab in view when the tabs scroll. Scrolls the strip only, never an ancestor.
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = tabsRef.current;
    const active = strip?.querySelector<HTMLElement>(".panel-tab.is-active");
    if (!strip || !active) return;
    if (active.offsetLeft < strip.scrollLeft) strip.scrollTo({ left: active.offsetLeft, behavior: "smooth" });
    else if (active.offsetLeft + active.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollTo({ left: active.offsetLeft + active.offsetWidth - strip.clientWidth, behavior: "smooth" });
    }
  }, [tab]);

  const visible = panelOpen && beside && project !== null;
  // The diffs mount the first time they are asked for.
  const showsChanges = visible && tab === "changes";
  const [changesSeen, setChangesSeen] = useState(showsChanges);
  if (showsChanges && !changesSeen) setChangesSeen(true);
  const style = { "--panel-w": `${width}px` } as CSSProperties;

  return (
    <section
      className={`panel${expanded ? " is-expanded" : ""}${visible ? "" : " is-closed"}`}
      style={style}
      aria-label="Side panel"
      inert={!visible}
    >
      <div className="panel-inner">
        {!expanded && <ResizeHandle />}
        <header className="panel-topbar" data-tauri-drag-region>
          {expanded && !sidebarOpen && <div className="traffic-light-space" data-tauri-drag-region />}
          <div className="pill-group panel-tabs">
            {/* Only the tabs scroll when the panel is narrow; the icon buttons stay put. */}
            <div className="panel-tabs-scroll" role="tablist" ref={tabsRef}>
              {TABS.map((t) => (
                <PanelTabButton
                  key={t.id}
                  label={t.label}
                  icon={t.icon}
                  active={tab === t.id}
                  disabled={t.id === "changes" && noGit}
                  shortcut={tabKeys[t.id]}
                  onClick={() => openPanel(t.id)}
                />
              ))}
              <span className="tab-indicator" aria-hidden />
            </div>
            <IconButton label="New terminal" disabled={!project} onClick={() => project && addTerminal(project.id)}>
              <Plus size={16} />
            </IconButton>
          </div>
          <div className="flex-1" data-tauri-drag-region />
          <div className="pill-group">
            <IconButton label={expanded ? "Shrink" : "Expand"} onClick={toggleExpanded}>
              {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </IconButton>
            <IconButton label="Hide panel" shortcut={panelKey} onClick={togglePanel}>
              <PanelRight size={16} />
            </IconButton>
          </div>
        </header>

        <div className="panel-body">
          {project && (
            <>
              <div className="panel-view" hidden={tab !== "changes"}>
                {changesSeen && <ChangesView project={project} git={git} visible={showsChanges} />}
              </div>
              <div className="panel-view" hidden={tab !== "files"}>
                {tab === "files" && (
                  <ErrorBoundary key={project.id}>
                    <Suspense fallback={null}>
                      <FilesView project={project} />
                    </Suspense>
                  </ErrorBoundary>
                )}
              </div>
            </>
          )}
          <div className="panel-view" hidden={tab !== "terminal"}>
            {/* Mounted from the first visit on, so shells survive tab switches */}
            {(tab === "terminal" || hasTerminals) && (
              <Suspense fallback={null}>
                <TerminalView visible={visible && tab === "terminal"} />
              </Suspense>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

interface PanelTabButtonProps {
  label: string;
  icon: React.ReactNode;
  active: boolean;
  disabled: boolean;
  shortcut: string;
  onClick: () => void;
}

/** The tooltip names the tab's shortcut. A disabled tab says why instead. */
function PanelTabButton({ label, icon, active, disabled, shortcut, onClick }: PanelTabButtonProps) {
  const tip = useTooltip(label, shortcut);
  return (
    <>
      <button
        type="button"
        role="tab"
        aria-selected={active}
        className={`panel-tab${active ? " is-active" : ""}`}
        disabled={disabled}
        title={disabled ? "Requires a git repository" : undefined}
        onClick={onClick}
        {...(disabled ? {} : tip.handlers)}
      >
        {icon}
        <span>{label}</span>
      </button>
      {!disabled && tip.tooltip}
    </>
  );
}

function ResizeHandle() {
  const setPanelWidth = useUi((s) => s.setPanelWidth);
  const dragging = useRef(false);

  return (
    <div
      className="panel-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize side panel"
      onPointerDown={(e) => {
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        document.body.classList.add("is-resizing");
      }}
      onPointerMove={(e) => {
        if (dragging.current) setPanelWidth(window.innerWidth - e.clientX);
      }}
      onPointerUp={(e) => {
        dragging.current = false;
        e.currentTarget.releasePointerCapture(e.pointerId);
        document.body.classList.remove("is-resizing");
      }}
    />
  );
}
