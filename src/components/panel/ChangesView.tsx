import { memo, useCallback, useRef, useState } from "react";
import { GitCompareArrows, RefreshCw } from "lucide-react";
import { fadeClasses } from "../../lib/scrollFade";
import type { FileDiff, Root } from "../../lib/types";
import { useScrollFades } from "../../lib/useScrollFade";
import { useGit, type GitProjectState } from "../../store/git";
import { useUi, type ChangesScope } from "../../store/ui";
import { IconButton } from "../ui/IconButton";
import { RollingNumber } from "../ui/RollingNumber";
import { Segmented } from "../ui/Segmented";
import { Spinner } from "../ui/Spinner";
import { BranchMenu } from "./BranchMenu";
import { DiffFile } from "./DiffFile";

/** A file counts as viewed until its diff changes. */
const viewedKey = (file: FileDiff) => `${file.path}:${file.additions}:${file.deletions}`;

/** The branch's whole work, or what is not committed yet. */
const SCOPES: { id: ChangesScope; label: string }[] = [
  { id: "branch", label: "Branch" },
  { id: "uncommitted", label: "Uncommitted" },
];

/** `.changes-scroll`'s bottom padding, which is not content left to read. */
const SCROLL_PADDING = 12;

interface ChangesViewProps {
  project: Root;
  git: GitProjectState;
  visible: boolean;
}

/** The changed files with their diffs. It holds still while it is out of view: long diffs are costly to redraw. */
export const ChangesView = memo(function ChangesView({ project, git }: ChangesViewProps) {
  const refresh = useGit((s) => s.refresh);
  const [viewed, setViewed] = useState<Record<string, boolean>>({});
  const scroller = useRef<HTMLDivElement>(null);
  const fades = useScrollFades(scroller, SCROLL_PADDING, { top: 0 });
  const onViewed = useCallback((file: FileDiff, value: boolean) => {
    const key = viewedKey(file);
    setViewed((v) => ((v[key] ?? false) === value ? v : { ...v, [key]: value }));
  }, []);
  const scope = useUi((s) => s.changesScope);
  const setScope = useUi((s) => s.setChangesScope);
  const uncommitted = scope === "uncommitted";
  const files = uncommitted ? git.working : git.files;
  const additions = uncommitted ? git.working.reduce((n, f) => n + f.additions, 0) : git.additions;
  const deletions = uncommitted ? git.working.reduce((n, f) => n + f.deletions, 0) : git.deletions;

  // Not read yet, or let go while another folder was open.
  const firstLoad = !git.loadedAt && !git.error;
  // Changes are measured against the default branch, so a thread branch shows all its work.
  const base = git.overview?.defaultBranch ?? null;
  const vsBase = base !== null && git.overview?.branch !== base ? base : null;

  return (
    <div className="changes">
      <div className="changes-bar">
        <BranchMenu projectId={project.id} git={git} />
        <div className="flex-1" />
        {additions + deletions > 0 && (
          // Keyed by what it counts: another folder or scope shows its number without rolling.
          <span className="stat" key={`${project.id}:${scope}`}>
            <span className="add">
              +<RollingNumber value={additions} />
            </span>
            <span className="del">
              −<RollingNumber value={deletions} />
            </span>
          </span>
        )}
        <Segmented label="Changes to show" options={SCOPES} value={scope} onChange={setScope} />
        <IconButton label="Refresh" size="sm" onClick={() => void refresh(project.id)}>
          {git.loading ? <Spinner size={14} /> : <RefreshCw size={14} />}
        </IconButton>
      </div>

      <div ref={scroller} className={`changes-scroll ${fadeClasses(fades)}`}>
        {firstLoad ? (
          <div className="panel-empty is-late">Loading…</div>
        ) : git.error?.kind === "notGitRepo" ? (
          <div className="panel-empty">
            <GitCompareArrows size={20} />
            <span>Not a git repo.</span>
            <span className="text-3">Run git init to track changes.</span>
          </div>
        ) : git.error ? (
          <div className="panel-empty">
            <span>Couldn't read changes.</span>
            <span className="text-3">{git.error.message}</span>
          </div>
        ) : files.length === 0 ? (
          <div className="panel-empty">
            <GitCompareArrows size={20} />
            <span>
              {uncommitted
                ? "Nothing uncommitted."
                : vsBase
                  ? `Nothing changed vs ${vsBase}.`
                  : `No changes on ${git.overview?.branch ?? "this branch"}.`}
            </span>
          </div>
        ) : (
          files.map((file) => (
            <DiffFile key={file.path} projectId={project.id} file={file} viewed={viewed[viewedKey(file)] ?? false} onViewed={onViewed} />
          ))
        )}
      </div>
    </div>
  );
  // A change of folder renders even out of view, else the last one's diffs would stay in memory.
}, (prev, next) => prev.project === next.project && (!next.visible || (prev.visible && prev.git === next.git)));
