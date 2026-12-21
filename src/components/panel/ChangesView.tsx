import { useState } from "react";
import { GitCompareArrows, RefreshCw } from "lucide-react";
import type { Project } from "../../lib/types";
import { useGit, useGitProject } from "../../store/git";
import { IconButton } from "../ui/IconButton";
import { BranchMenu } from "./BranchMenu";
import { DiffFile } from "./DiffFile";

export function ChangesView({ project }: { project: Project }) {
  const git = useGitProject(project.id);
  const refresh = useGit((s) => s.refresh);
  const [viewed, setViewed] = useState<Record<string, boolean>>({});

  const firstLoad = git.loading && !git.loadedAt;

  return (
    <div className="changes">
      <div className="changes-bar">
        <BranchMenu projectId={project.id} git={git} />
        <div className="flex-1" />
        {git.additions + git.deletions > 0 && (
          <span className="stat">
            <span className="add">+{git.additions}</span>
            <span className="del">−{git.deletions}</span>
          </span>
        )}
        <IconButton label="Refresh changes" size="sm" onClick={() => void refresh(project.id)}>
          <RefreshCw size={14} className={git.loading ? "spin" : undefined} />
        </IconButton>
      </div>

      <div className="changes-scroll">
        {firstLoad ? (
          <div className="panel-empty">Reading changes…</div>
        ) : git.error?.kind === "notGitRepo" ? (
          <div className="panel-empty">
            <GitCompareArrows size={20} />
            <span>{project.name} is not a git repository.</span>
            <span className="text-3">Run git init in the terminal to track changes.</span>
          </div>
        ) : git.error ? (
          <div className="panel-empty">
            <span>Couldn't read changes.</span>
            <span className="text-3">{git.error.message}</span>
          </div>
        ) : git.files.length === 0 ? (
          <div className="panel-empty">
            <GitCompareArrows size={20} />
            <span>No changes on {git.overview?.branch ?? "this branch"}.</span>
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
              />
            );
          })
        )}
      </div>
    </div>
  );
}
