import { useCallback, useEffect, useRef } from "react";
import { useWhileChecking } from "../../lib/useWhileChecking";
import { useGitProject } from "../../store/git";
import { usePulls } from "../../store/pulls";

/** After a push the forge registers checks late, and can still answer about the old commit. */
const AFTER_PUSH = [8_000, 30_000];
/** How often a pull request that is being waited on is looked at. */
const WAITING_EVERY = 30_000;

/**
 * Keeps the pull requests of the folder's branch right, for the overview's list and the git island.
 * `working`: an agent is at work, which may push or open one itself.
 */
export function usePullsSync(rootId: string | null, working: boolean) {
  const git = useGitProject(rootId);
  const load = usePulls((s) => s.load);
  const entry = usePulls((s) => (rootId ? s.byRoot[rootId] : undefined));
  const branch = git.overview?.branch ?? null;
  const head = git.overview?.headShort ?? null;
  const ahead = git.overview?.ahead ?? 0;
  const hasUpstream = git.overview?.hasUpstream ?? false;
  const { rewritten } = git;

  const reload = useCallback(async () => {
    if (rootId && branch) await load(rootId, branch, true);
  }, [rootId, branch, load]);

  // Another branch, a commit or a push asks the forge again.
  useEffect(() => void reload(), [reload, head, ahead, hasUpstream, rewritten]);

  const wasWorking = useRef(working);
  useEffect(() => {
    if (wasWorking.current && !working) void reload();
    wasWorking.current = working;
  }, [working, reload]);

  // Coming back to the window re-reads at most once a minute.
  useEffect(() => {
    if (rootId && branch) void load(rootId, branch);
  }, [rootId, branch, git.loadedAt, load]);

  const seen = useRef({ rootId, branch, head, ahead });
  useEffect(() => {
    const before = seen.current;
    seen.current = { rootId, branch, head, ahead };
    if (!rootId || !branch || before.rootId !== rootId || before.branch !== branch) return;
    if (before.head === head && before.ahead === ahead) return;
    const again = () => {
      const known = usePulls.getState().byRoot[rootId];
      if (known?.branch === branch && known.items.some((pr) => pr.state === "open" || pr.state === "draft")) void reload();
    };
    const timers = AFTER_PUSH.map((delay) => window.setTimeout(again, delay));
    return () => timers.forEach(window.clearTimeout);
  }, [rootId, branch, head, ahead, reload]);

  const items = entry && entry.branch === branch ? entry.items : [];
  // With nothing left to push, what is known should be about HEAD: else the read failed or the
  // forge is slow.
  const settled = ahead === 0 && git.behind === 0 && !rewritten && head !== null;
  // Only while signed in, which `messages` tells: signed out, reads are scarce.
  const waiting = items.some(
    (pr) =>
      (pr.state === "open" || pr.state === "draft") &&
      pr.messages !== null &&
      (pr.checks === "running" ||
        pr.merge?.state === "checking" ||
        (settled && (entry?.head !== head || !pr.headSha?.startsWith(head)))),
  );
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => {
      if (document.hasFocus()) void reload();
    }, WAITING_EVERY);
    return () => window.clearInterval(timer);
  }, [waiting, reload]);

  useWhileChecking(
    items.some((pr) => pr.merge?.state === "checking"),
    entry?.loadedAt,
    reload,
  );
}
