import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, FileText, Folder, FolderOpen, MessageSquare, Search, TextSearch } from "lucide-react";
import { searchFiles, searchText } from "../../lib/commands";
import type { FileMatch, Project, TextMatch, ThreadSummary } from "../../lib/types";
import { useEscape } from "../../lib/useEscape";
import { useLeave } from "../../lib/useLeave";
import { useAutomations } from "../../store/automations";
import { usePullDialog } from "../../store/pullDialog";
import { reportError } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { HoverList } from "../ui/HoverList";
import { Menu, MenuItem, MenuLabel, useMenuAnchor } from "../ui/Menu";

type Tab = "files" | "text" | "threads";
type Scope = "project" | "all";

type Result =
  | { kind: "file"; key: string; project: Project; match: FileMatch }
  | { kind: "text"; key: string; project: Project; match: TextMatch }
  | { kind: "thread"; key: string; project: Project; thread: ThreadSummary };

const TABS: { id: Tab; label: string; icon: ReactNode; hint: string }[] = [
  { id: "files", label: "Files", icon: <FileText size={14} />, hint: "⌘1" },
  { id: "text", label: "Text", icon: <TextSearch size={14} />, hint: "⌘2" },
  { id: "threads", label: "Threads", icon: <MessageSquare size={14} />, hint: "⌘3" },
];

const PLACEHOLDER: Record<Tab, string> = {
  files: "File name…",
  text: "Text in files…",
  threads: "Thread title…",
};

const DEBOUNCE_MS = 110;

/** ⌘P: find files by name, text inside files, or threads, across projects. */
export function SearchDialog() {
  const open = useUi((s) => s.searchOpen);
  if (!open) return null;
  return <Dialog />;
}

function Dialog() {
  const close = useUi((s) => s.setSearchOpen);
  const projects = useWorkspace((s) => s.projects);
  const threads = useWorkspace((s) => s.threads);
  const activeProjectId = useWorkspace((s) => s.activeProjectId);
  const recentFiles = useUi((s) => s.recentFiles);
  useEscape(() => close(false));

  const [tab, setTab] = useState<Tab>("files");
  const [scope, setScope] = useState<Scope>("project");
  const [textProjectId, setTextProjectId] = useState<string | null>(activeProjectId ?? projects[0]?.id ?? null);
  const [query, setQuery] = useState("");
  const [remote, setRemote] = useState<Result[]>([]);
  const [loading, setLoading] = useState(false);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const requestSeq = useRef(0);
  const overlay = useRef<HTMLDivElement>(null);
  useLeave(overlay);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? null;
  const textProject = projects.find((p) => p.id === textProjectId) ?? activeProject;
  const scopedProjects = scope === "all" || !activeProject ? projects : [activeProject];
  const trimmed = query.trim();

  // Remote searches: files (one call per project in scope) and text (one project).
  useEffect(() => {
    if (tab === "threads") return;
    const seq = ++requestSeq.current;
    if (!trimmed || (tab === "text" && !textProject)) {
      setRemote([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        let results: Result[] = [];
        if (tab === "files") {
          const perProject = await Promise.all(
            scopedProjects.map(async (project) => {
              const matches = await searchFiles(project.id, trimmed).catch((e) => {
                reportError(e);
                return [] as FileMatch[];
              });
              return matches.map<Result>((match) => ({ kind: "file", key: `${project.id}:${match.path}`, project, match }));
            }),
          );
          results = interleave(perProject).slice(0, 60);
        } else if (textProject) {
          const matches = await searchText(textProject.id, trimmed);
          results = matches.map<Result>((match) => ({
            kind: "text",
            key: `${textProject.id}:${match.path}:${match.line}`,
            project: textProject,
            match,
          }));
        }
        if (seq !== requestSeq.current) return;
        setRemote(results);
      } catch (e) {
        if (seq === requestSeq.current) reportError(e);
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // scopedProjects is derived from scope + projects, both listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, trimmed, scope, projects, textProject?.id]);

  // Local results: recents with an empty query, threads always.
  const results = useMemo<Result[]>(() => {
    if (tab === "threads") {
      const q = trimmed.toLowerCase();
      const ids = new Set(scopedProjects.map((p) => p.id));
      return threads
        .filter((t) => ids.has(t.projectId) && (!q || t.title.toLowerCase().includes(q)))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 60)
        .flatMap<Result>((thread) => {
          const project = projects.find((p) => p.id === thread.projectId);
          return project ? [{ kind: "thread", key: thread.id, project, thread }] : [];
        });
    }
    if (tab === "files" && !trimmed) {
      return scopedProjects.flatMap((project) =>
        (recentFiles[project.id] ?? []).map<Result>((path) => ({
          kind: "file",
          key: `${project.id}:${path}`,
          project,
          match: { path, name: path.split("/").pop() ?? path, positions: [] },
        })),
      );
    }
    return remote;
  }, [tab, trimmed, scopedProjects, threads, projects, recentFiles, remote]);

  useEffect(() => setCursor(0), [results]);

  // Keep the keyboard cursor in view.
  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-index="${cursor}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const openResult = useCallback(
    (r: Result) => {
      const ws = useWorkspace.getState();
      const ui = useUi.getState();
      if (r.kind === "thread") {
        void ws.selectThread(r.thread.id);
      } else {
        if (ws.activeProjectId !== r.project.id || ws.activeWorktreeId !== null) ws.selectProject(r.project.id);
        ui.selectFile(r.project.id, r.match.path, r.kind === "text" ? r.match.line : undefined);
        ui.openPanel("files");
      }
      close(false);
      // They would cover what was just opened. What is typed in them is kept.
      usePullDialog.getState().close();
      useAutomations.getState().close();
    },
    [close],
  );

  const switchTab = (next: Tab) => {
    setTab(next);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor((c) => Math.min(results.length - 1, c + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = results[cursor];
      if (r) openResult(r);
    } else if (e.key === "Tab") {
      e.preventDefault();
      const i = TABS.findIndex((t) => t.id === tab);
      const next = TABS[(i + (e.shiftKey ? TABS.length - 1 : 1)) % TABS.length]!;
      switchTab(next.id);
    } else if (e.metaKey && ["1", "2", "3"].includes(e.key)) {
      e.preventDefault();
      switchTab(TABS[Number(e.key) - 1]!.id);
    }
  };

  const showProject = scope === "all" || tab === "text";
  const emptyText = !trimmed
    ? tab === "text"
      ? "Type to search inside files."
      : tab === "files"
        ? "Recent files show here. Type to search."
        : "No threads yet."
    : loading
      ? "Searching…"
      : "No matches.";

  return (
    <div ref={overlay} className="search-overlay" onMouseDown={() => close(false)}>
      <div className="search" role="dialog" aria-label="Search" onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
        <div className="search-input">
          <Search size={16} className="text-3" />
          <input
            ref={inputRef}
            autoFocus
            value={query}
            placeholder={PLACEHOLDER[tab]}
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
          />
          <kbd className="search-esc">esc</kbd>
        </div>

        <div className="search-bar">
          <div className="search-tabs" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`search-tab${tab === t.id ? " is-active" : ""}`}
                onClick={() => switchTab(t.id)}
              >
                {t.icon}
                {t.label}
              </button>
            ))}
            <span className="tab-indicator" aria-hidden />
          </div>
          <div className="search-scope">
            {tab === "text" ? (
              <ProjectPicker projects={projects} value={textProject} onChange={(p) => setTextProjectId(p.id)} />
            ) : (
              <>
                <button type="button" className={`chip${scope === "project" ? " is-on" : ""}`} onClick={() => setScope("project")}>
                  <Folder size={12} />
                  {activeProject?.name ?? "Project"}
                </button>
                <button type="button" className={`chip${scope === "all" ? " is-on" : ""}`} onClick={() => setScope("all")}>
                  All projects
                </button>
              </>
            )}
          </div>
        </div>

        <HoverList className="search-results" ref={listRef}>
          {results.length === 0 ? (
            <div className="search-empty">{emptyText}</div>
          ) : (
            results.map((r, i) => (
              <ResultRow key={r.key} result={r} index={i} active={i === cursor} showProject={showProject} query={trimmed} onOpen={openResult} />
            ))
          )}
        </HoverList>

        <div className="search-footer">
          <span>
            <kbd>↑↓</kbd>move
          </span>
          <span>
            <kbd>↩</kbd>open
          </span>
          <span>
            <kbd>⇥</kbd>switch
          </span>
          {loading && <span className="search-loading">Searching…</span>}
        </div>
      </div>
    </div>
  );
}

interface RowProps {
  result: Result;
  index: number;
  active: boolean;
  showProject: boolean;
  query: string;
  onOpen: (r: Result) => void;
}

function ResultRow({ result, index, active, showProject, query, onOpen }: RowProps) {
  const badge = showProject && (
    <span className="search-badge">
      <Folder size={11} />
      {result.project.name}
    </span>
  );

  if (result.kind === "thread") {
    return (
      <div className={`search-row hover-item${active ? " is-active" : ""}`} data-index={index} onClick={() => onOpen(result)}>
        <MessageSquare size={15} className="text-2" />
        <div className="search-row-main">
          <div className="search-row-title">
            <span className="search-row-name">{result.thread.title}</span>
          </div>
        </div>
        {badge}
      </div>
    );
  }

  const { path } = result.match;
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash) : "";
  const name = slash >= 0 ? path.slice(slash + 1) : path;

  if (result.kind === "file") {
    const nameStart = slash + 1;
    const inName = result.match.positions.filter((p) => p >= nameStart).map((p) => p - nameStart);
    const inDir = result.match.positions.filter((p) => p < nameStart);
    return (
      <div className={`search-row hover-item${active ? " is-active" : ""}`} data-index={index} onClick={() => onOpen(result)}>
        <FileText size={15} className="text-2" />
        <div className="search-row-main">
          <div className="search-row-title">
            <span className="search-row-name">{highlightAt(name, inName)}</span>
            {dir && <span className="search-row-dir">{highlightAt(dir, inDir)}</span>}
          </div>
        </div>
        {badge}
      </div>
    );
  }

  return (
    <div className={`search-row hover-item${active ? " is-active" : ""}`} data-index={index} onClick={() => onOpen(result)}>
      <TextSearch size={15} className="text-2" />
      <div className="search-row-main">
        <div className="search-row-title">
          <span className="search-row-name">{name}</span>
          <span className="search-row-line">:{result.match.line}</span>
          {dir && <span className="search-row-dir">{dir}</span>}
        </div>
        <div className="search-snippet">{highlightNeedle(result.match.text, query)}</div>
      </div>
      {badge}
    </div>
  );
}

function ProjectPicker({ projects, value, onChange }: { projects: Project[]; value: Project | null; onChange: (p: Project) => void }) {
  const menu = useMenuAnchor();
  return (
    <>
      <button type="button" className="chip is-on" onClick={(e) => menu.openAt(e)} aria-label="Project to search">
        <Folder size={12} />
        {value?.name ?? "Project"}
        <ChevronDown size={12} className="text-3" />
      </button>
      {menu.anchor && (
        <Menu anchor={menu.anchor} align="end" onClose={menu.close}>
          <MenuLabel>Search in</MenuLabel>
          {projects.map((p) => (
            <MenuItem
              key={p.id}
              icon={p.id === value?.id ? <FolderOpen size={14} /> : <Folder size={14} />}
              label={p.name}
              checked={p.id === value?.id}
              onSelect={() => {
                menu.close();
                onChange(p);
              }}
            />
          ))}
        </Menu>
      )}
    </>
  );
}

/** Wraps the chars at `positions` in <mark>. */
function highlightAt(text: string, positions: number[]): ReactNode {
  if (positions.length === 0) return text;
  const set = new Set(positions);
  const out: ReactNode[] = [];
  let run = "";
  let marked = false;
  const flush = () => {
    if (!run) return;
    out.push(marked ? <mark key={out.length}>{run}</mark> : run);
    run = "";
  };
  Array.from(text).forEach((ch, i) => {
    const m = set.has(i);
    if (m !== marked) {
      flush();
      marked = m;
    }
    run += ch;
  });
  flush();
  return out;
}

/** Marks the first case-insensitive occurrence of `needle`. */
function highlightNeedle(text: string, needle: string): ReactNode {
  const i = needle ? text.toLowerCase().indexOf(needle.toLowerCase()) : -1;
  if (i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + needle.length)}</mark>
      {text.slice(i + needle.length)}
    </>
  );
}

/** Round-robins arrays so one project can't crowd out the others. */
function interleave<T>(lists: T[][]): T[] {
  const out: T[] = [];
  const max = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < max; i++) for (const l of lists) if (l[i] !== undefined) out.push(l[i]!);
  return out;
}
