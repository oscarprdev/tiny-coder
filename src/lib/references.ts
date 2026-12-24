import type { CodeSelection, CommentSelection, ConversationItem, DiffLineKind, Forge } from "./types";
import { useReferences } from "../store/references";
import { useUi } from "../store/ui";
import { useWorkspace } from "../store/workspace";

export type ReferenceTarget = "current" | "new";

/**
 * Puts selected code in a thread's composer: the active thread, or a new one in the
 * active folder. A new thread is also used when none is open, and keeps the side panel, where the
 * code was selected. Nothing is sent. An expanded panel shrinks, as it hides the chat.
 */
export async function addReference(selection: Omit<CodeSelection, "id">, target: ReferenceTarget) {
  const workspace = useWorkspace.getState();
  let threadId = target === "current" ? workspace.activeThreadId : null;
  if (!threadId) {
    const created = await workspace.createThread(undefined, { keepLayout: true });
    if (!created) return;
    threadId = created.id;
  }
  useReferences.getState().add(threadId, selection);
  useUi.getState().shrinkPanel();
}

/**
 * Puts a pull request comment in a thread's composer: the active thread, or a new one in the
 * pull request's folder. Nothing is sent, and an expanded panel shrinks. False when the thread couldn't be created.
 */
export async function addComment(rootId: string, comment: CommentSelection, target: ReferenceTarget): Promise<boolean> {
  const workspace = useWorkspace.getState();
  let threadId = target === "current" ? workspace.activeThreadId : null;
  if (!threadId) {
    const worktree = workspace.worktrees.find((w) => w.id === rootId);
    const created = await workspace.createThread(
      worktree ? { projectId: worktree.projectId, worktreeId: worktree.id } : { projectId: rootId },
    );
    if (!created) return false;
    threadId = created.id;
  }
  useReferences.getState().addComment(threadId, comment);
  useUi.getState().shrinkPanel();
  return true;
}

const DIFF_MARK: Record<DiffLineKind, string> = { add: "+", remove: "-", context: " " };

/** A pull request's conversation as the agent gets it. `branch` is the pull request's. */
export function commentSelection(forge: Forge, number: number, branch: string, item: ConversationItem): CommentSelection | null {
  const [first] = item.messages;
  if (!first) return null;
  const { code } = item;
  return {
    number,
    commentId: first.id,
    author: first.author,
    forge: forge === "github" ? undefined : forge,
    path: code ? (code.localPath ?? code.path) : null,
    line: code?.endLine ?? null,
    branch,
    outdated: code?.outdated ?? false,
    removed: code?.removed ?? false,
    diff: (code?.lines ?? []).map((line) => `${DIFF_MARK[line.kind]}${line.text}`).join("\n"),
    messages: item.messages.map(({ author, body }) => ({ author, body })),
  };
}
