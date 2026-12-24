import { gitConversation, gitPipeline } from "../../lib/commands";
import type { ForgeWords } from "../../lib/forge";
import { addressCommentsMessage, fixChecksMessage } from "../../lib/gitActions";
import { MAX_REFERENCES } from "../../lib/messageQueue";
import { commentSelection } from "../../lib/references";
import type { CommentSelection, PullRequest } from "../../lib/types";
import { usePulls } from "../../store/pulls";

/** A message for the agent. */
export interface AgentMessage {
  text: string;
  comments?: CommentSelection[];
  /** Runs once it is saved. */
  onSaved?: () => void;
}

/** The failed jobs are named when they can be read. */
export async function checksRequest(rootId: string, forge: ForgeWords, open: PullRequest): Promise<AgentMessage | null> {
  if (!open.headSha) return null;
  const groups = await gitPipeline(rootId, open.number, open.headSha).catch(() => []);
  const failed = groups.flatMap((group) => group.stages.flat()).filter((job) => job.status === "failed");
  return { text: fixChecksMessage(forge.ref(open.number), failed.slice(0, 10)) };
}

/**
 * The unresolved conversations the agent was not sent yet go with it. With none left, `show` opens
 * them instead and nothing is sent.
 */
export async function commentsRequest(
  rootId: string,
  forge: ForgeWords,
  branch: string,
  { number }: PullRequest,
  show: () => void,
): Promise<AgentMessage | null> {
  const { items } = await gitConversation(rootId, number);
  // As it is now, after the read.
  const store = usePulls.getState();
  const known = store.addressed[rootId];
  const sent = known?.number === number ? known.ids : [];
  const unresolved = items.filter((item) => item.resolvable && !item.resolved);
  const picked = unresolved
    .filter((item) => !sent.includes(item.id))
    .flatMap((item) => {
      const comment = commentSelection(forge.id, number, branch, item);
      return comment ? [{ id: item.id, comment }] : [];
    })
    .slice(0, MAX_REFERENCES);
  const mark = () =>
    store.markAddressed(
      rootId,
      number,
      picked.map((p) => p.id),
      unresolved.map((item) => item.id),
    );
  if (picked.length === 0) {
    mark();
    show();
    return null;
  }
  return { text: addressCommentsMessage(forge.ref(number)), comments: picked.map((p) => p.comment), onSaved: mark };
}
