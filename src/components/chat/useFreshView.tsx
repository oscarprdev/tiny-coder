import { useState } from "react";
import { GitMerge } from "lucide-react";
import { useForge } from "../../store/forge";
import { useGit, useGitProject } from "../../store/git";
import { useMergedPull } from "../../store/pulls";
import { useToasts } from "../../store/toasts";
import { isWorking, placeLabel, useWorkspace } from "../../store/workspace";
import { Spinner } from "../ui/Spinner";
import type { IslandView } from "./islandTypes";

/**
 * Once the folder's branch is merged: the chip brings the default branch up to date with origin and
 * opens a new thread on it.
 */
export function useFreshView(rootId: string, projectId: string): IslandView | null {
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

  return {
    label: "Branch merged",
    face: {
      key: "fresh",
      icon: busy ? (
        <Spinner size={12} />
      ) : (
        <span className="agent-icon is-merged">
          <GitMerge size={12} />
        </span>
      ),
      title: "New thread",
      detail: `in sync with ${main}`,
    },
    hint: `${forge.ref(merged)} merged ${branch}`,
    press: { off: busy, onClick: () => void open() },
    items: [],
  };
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
