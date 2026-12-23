import { useState } from "react";
import { GitMerge } from "lucide-react";
import { useForge } from "../../store/forge";
import { useGit, useGitProject } from "../../store/git";
import { useMergedPull } from "../../store/pulls";
import { useToasts } from "../../store/toasts";
import { isWorking, placeLabel, useWorkspace } from "../../store/workspace";
import { Button } from "../ui/Button";

interface FreshThreadCardProps {
  /** The folder of the open thread: a project or a worktree id. */
  rootId: string;
  projectId: string;
}

/**
 * Above the composer once the folder's branch is merged: brings the default branch up to date
 * with origin and opens a new thread on it.
 */
export function FreshThreadCard({ rootId, projectId }: FreshThreadCardProps) {
  const merged = useMergedPull(rootId);
  const { overview } = useGitProject(rootId);
  const forge = useForge(rootId);
  const [busy, setBusy] = useState(false);
  const branch = overview?.branch;
  const main = overview?.defaultBranch;
  if (merged === null || !branch || !main) return null;

  const open = async () => {
    setBusy(true);
    await openFreshThread(rootId, projectId, main);
    setBusy(false);
  };

  return (
    <div className="agent-dock">
      <div className="agent-card fresh-card" role="group" aria-label="Branch merged">
        <span className="agent-icon is-merged">
          <GitMerge size={16} />
        </span>
        <span className="agent-card-title">Open a new thread in sync with {main}</span>
        <span className="agent-card-status" title={branch}>
          {forge.ref(merged)} merged {branch}
        </span>
        <Button className="btn btn-sm btn-primary" busy={busy} onClick={() => void open()}>
          Open
        </Button>
      </div>
    </div>
  );
}

async function openFreshThread(rootId: string, projectId: string, main: string) {
  const folder = await folderFor(rootId, projectId, main);
  const workspace = useWorkspace.getState();
  // Its files would change under the agent.
  if (workspace.threads.some((t) => (t.worktreeId ?? t.projectId) === folder && isWorking(workspace, t.id))) {
    useToasts.getState().show("Wait for the agent to finish", placeLabel(folder, main));
    return;
  }
  if (!(await useGit.getState().syncDefault(folder, main))) return;
  await workspace.createThread({ projectId, worktreeId: folder === projectId ? null : folder });
}

/**
 * Git checks a branch out in one folder only, so a folder of the project that already has `main`
 * is the one to use; else the thread's own folder switches to it.
 */
async function folderFor(rootId: string, projectId: string, main: string): Promise<string> {
  const worktrees = useWorkspace.getState().worktrees.filter((w) => w.projectId === projectId);
  const folders = [projectId, ...worktrees.map((w) => w.id)];
  await Promise.all(folders.map((id) => useGit.getState().refreshOverview(id)));
  const { byProject } = useGit.getState();
  return folders.find((id) => byProject[id]?.overview?.branch === main) ?? rootId;
}
