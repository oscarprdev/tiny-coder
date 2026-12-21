import { useState } from "react";
import { GitCompareArrows, RefreshCw } from "lucide-react";
import type { Root } from "../../lib/types";
import { useGit, useGitProject } from "../../store/git";
import { IconButton } from "../ui/IconButton";
import { BranchMenu } from "./BranchMenu";
import { DiffFile } from "./DiffFile";

export function ChangesView({ project }: { project: Root }) {
  const git = useGitProject(project.id);
  const refresh = useGit((s) => s.refresh);
  const [viewed, setViewed] = useState<Record<string, boolean>>({});

  const firstLoad = git.loading && !git.loadedAt;
  // Changes are measured against the default branch, so a thread branch shows all its work.
  const base = git.overview?.defaultBranch ?? null;
  const vsBase = base !== null && git.overview?.branch !== base ? base : null;

  return (
    <div className="changes">
      <div className="changes-bar">
        <BranchMenu projectId={project.id} git={git} />
        {vsBase && <span className="text-3">vs {vsBase}</span>}
        <div className="flex-1" />
        {git.additions + git.deletions > 0 && (
          <span className="stat">
            <span className="add">+{git.additions}</span>
            <span className="del">−{git.deletions}</span>
          </span>
        )}
        <IconButton label="Refresh" size="sm" onClick={() => void refresh(project.id)}>
          <RefreshCw size={14} className={git.loading ? "spin" : undefined} />
        </IconButton>
      </div>

      <div className="changes-scroll">
        {firstLoad ? (
          <div className="panel-empty">Loading…</div>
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
        ) : git.files.length === 0 ? (
          <div className="panel-empty">
            <GitCompareArrows size={20} />
            <span>{vsBase ? `Nothing changed vs ${vsBase}.` : `No changes on ${git.overview?.branch ?? "this branch"}.`}</span>
          </div>
        ) : (
          git.files.map((file) => {
            const key = `${file.path}:${file.additions}:${file.deletions}`;
            return (
              <DiffFile
                key={file.path}
                projectId={project.id}
                file={file}
                viewed={viewed[key] ?? false}
                onToggleViewed={() => setViewed((v) => ({ ...v, [key]: !v[key] }))}
                onReveal={() => setViewed((v) => (v[key] ? { ...v, [key]: false } : v))}
              />
            );
          })
        )}
      </div>
    </div>
  );
}
