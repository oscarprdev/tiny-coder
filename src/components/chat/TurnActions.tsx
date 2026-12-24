import { use, useEffect, useState, type ReactNode } from "react";
import { FileText } from "lucide-react";
import { splitPath } from "../../lib/path";
import type { FileDiff } from "../../lib/types";
import { useGit, useGitProject } from "../../store/git";
import { useUi } from "../../store/ui";
import { ChatScope, useActiveRoot } from "../../store/workspace";
import { Collapse } from "../ui/Collapse";
import { HoverList } from "../ui/HoverList";
import { RollingNumber } from "../ui/RollingNumber";

const VISIBLE_ROWS = 3;

/**
 * Under the last reply: the files changed and not committed, when there are any, and `footer`, the
 * reply's Copy and time. Committing them is the git island's (`GitIsland`).
 */
export function TurnActions({ footer = null }: { footer?: ReactNode }) {
  const root = useActiveRoot();
  // A bot's chat has no card: its files open in the thread view, whose folder is another.
  const scoped = use(ChatScope) !== null;
  const rootId = scoped ? null : (root?.id ?? null);
  const git = useGitProject(rootId);
  const refresh = useGit((s) => s.refresh);

  // The turn that just ended may have edited files.
  useEffect(() => {
    if (rootId) void refresh(rootId);
  }, [rootId, refresh]);

  if (!rootId || git.error || git.working.length === 0) return footer;

  return (
    <div className="turn-actions">
      <ChangesCard rootId={rootId} files={git.working} />
      {footer}
    </div>
  );
}

function ChangesCard({ rootId, files }: { rootId: string; files: FileDiff[] }) {
  const [all, setAll] = useState(false);
  const openDiff = useUi((s) => s.openDiff);
  const additions = files.reduce((n, f) => n + f.additions, 0);
  const deletions = files.reduce((n, f) => n + f.deletions, 0);
  const more = files.length - VISIBLE_ROWS;

  const row = (file: FileDiff) => {
    const { name, dir } = splitPath(file.path);
    return (
      <button
        key={file.path}
        type="button"
        className="changes-card-row hover-item"
        title={file.path}
        onClick={() => openDiff(rootId, file.path)}
      >
        <FileText size={15} className="text-2" />
        <span className="truncate">
          <span className="text-2">{dir}</span>
          {name}
        </span>
        <span className="stat" key={rootId}>
          <span className="add">
            +<RollingNumber value={file.additions} />
          </span>
          <span className="del">
            −<RollingNumber value={file.deletions} />
          </span>
        </span>
      </button>
    );
  };

  return (
    <section className="changes-card" aria-label="Changes">
      <header className="changes-card-head">
        <span>Changes</span>
        <span className="text-3">{files.length}</span>
        <div className="flex-1" />
        <span className="stat" key={rootId}>
          <span className="add">
            +<RollingNumber value={additions} />
          </span>
          <span className="del">
            −<RollingNumber value={deletions} />
          </span>
        </span>
      </header>
      <HoverList className={`changes-card-list${more > 0 ? " is-foldable" : ""}${all ? " is-open" : ""}`}>
        {files.slice(0, VISIBLE_ROWS).map(row)}
        {more > 0 && (
          <Collapse open={all}>
            <div className="list-section">{files.slice(VISIBLE_ROWS).map(row)}</div>
          </Collapse>
        )}
      </HoverList>
      {more > 0 && (
        <button type="button" className="expandable-toggle" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? "Show less" : `Show ${more} more`}
        </button>
      )}
    </section>
  );
}
