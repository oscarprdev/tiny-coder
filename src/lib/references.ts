import type { CodeSelection } from "./types";
import { useReferences } from "../store/references";
import { useWorkspace } from "../store/workspace";

export type ReferenceTarget = "current" | "new";

/**
 * Puts selected code in a thread's composer: the active thread, or a new one in the
 * active folder. A new thread is also used when none is open. Nothing is sent.
 */
export async function addReference(selection: Omit<CodeSelection, "id">, target: ReferenceTarget) {
  const workspace = useWorkspace.getState();
  let threadId = target === "current" ? workspace.activeThreadId : null;
  if (!threadId) {
    const created = await workspace.createThread();
    if (!created) return;
    threadId = created.id;
  }
  useReferences.getState().add(threadId, selection);
}
