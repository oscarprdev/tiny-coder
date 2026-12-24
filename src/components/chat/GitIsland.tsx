import { Suspense, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { ArrowUpFromLine, GitCommitHorizontal, GitPullRequest, TriangleAlert } from "lucide-react";
import { commitMessage, fixConflictsMessage, gitActions, type ConflictFix, type GitAction } from "../../lib/gitActions";
import { providerOf } from "../../lib/providers";
import type { Message, PullRequestPlan, ThreadSummary } from "../../lib/types";
import { useLeave } from "../../lib/useLeave";
import { useForge } from "../../store/forge";
import { useGit, useGitProject } from "../../store/git";
import { useModelFor } from "../../store/models";
import { useMergedPull, usePulls } from "../../store/pulls";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { CreatePullRequestDialog } from "../Dialogs";
import { usePullRequestCheck } from "../git/usePullRequestCheck";
import { Menu } from "../ui/Menu";
import { RollingNumber } from "../ui/RollingNumber";
import { Spinner } from "../ui/Spinner";
import { ActionIsland, type Fold, type IslandPress } from "./ActionIsland";
import { CONFLICTS_TALLEST, FixConflictsForm, type ConflictsTarget } from "./FixConflictsForm";
import { permissionFor, useFullAccessGate } from "./PermissionPicker";

const FORM_WIDTH = 260;

interface GitIslandProps {
  /** The folder of the open thread: a project or a worktree id. */
  rootId: string;
  thread: ThreadSummary;
  /** The thread's messages, once there is an answer to act on; else there are no actions. */
  messages: Message[] | null;
  /** What has this place when there is nothing to do. */
  children: ReactNode;
}

/**
 * The git actions of the folder in the action island over the composer: solve conflicts, commit,
 * push, then open a pull request. What they open is kept here, outside the island, whose handlers
 * would reach it through React and break the form, and so that it stays as the actions change.
 */
export function GitIsland({ rootId, thread, messages, children }: GitIslandProps) {
  const git = useGitProject(rootId);
  const commit = useGit((s) => s.commit);
  const push = useGit((s) => s.push);
  const forcePush = useGit((s) => s.forcePush);
  const pulls = usePulls((s) => s.byRoot[rootId]);
  const loadPulls = usePulls((s) => s.load);
  const merged = useMergedPull(rootId);
  const forge = useForge(rootId);
  const lastPermission = useUi((s) => s.lastPermission);
  const permission = permissionFor(thread.permission ?? lastPermission, providerOf(useModelFor(thread)));
  const full = useFullAccessGate();
  const [running, setRunning] = useState<GitAction | null>(null);
  const [creating, setCreating] = useState<{ branch: string; plan: PullRequestPlan } | null>(null);
  const [fixing, setFixing] = useState<(ConflictsTarget & { anchor: DOMRect }) | null>(null);

  const overview = git.overview;
  const branch = overview?.branch ?? null;
  const changed = git.working.length;
  const ahead = overview?.ahead ?? 0;
  // The changes are only known once the folder was read in full.
  const known = messages !== null && !git.error && git.loadedAt > 0;
  // Once merged, only what is not committed is left: the commits and conflicts git still sees are moot.
  const done = merged !== null;
  const pushed =
    known && !done && changed === 0 && ahead === 0 &&
    branch !== null && branch !== overview?.defaultBranch && Boolean(overview?.hasUpstream);

  useEffect(() => {
    if (pushed && branch) void loadPulls(rootId, branch);
  }, [rootId, branch, pushed, loadPulls]);

  // The form speaks of the branch and state it was opened with.
  useEffect(() => setFixing(null), [branch, git.operation]);

  const branchPulls = pulls?.branch === branch ? pulls : undefined;
  // GitHub may know a newer base than the last fetch. Its answer counts only about the commit checked
  // out: an old one would bring back conflicts already fixed.
  const head = overview?.headShort;
  const stuck = branchPulls?.items.find((pr) => pr.merge?.state === "conflicts" && head && pr.merge.headSha.startsWith(head));
  const conflictsWith = git.conflictsWith ?? (stuck?.merge ? `origin/${stuck.merge.base}` : null);
  const check = usePullRequestCheck(rootId, branch, pushed && head);
  const canCreate = pushed && check.plan !== null && branchPulls !== undefined;

  const actions = known
    ? gitActions({
        operation: git.operation,
        branch,
        conflictsWith: done ? null : conflictsWith,
        changed,
        ahead: done ? 0 : ahead,
        canCreate,
      })
    : [];

  const run = async (action: "commit" | "push") => {
    if (!branch || !messages) return;
    setRunning(action);
    try {
      if (action === "commit") await commit(rootId, branch, commitMessage(messages));
      else if (await (git.rewritten ? forcePush : push)(rootId, branch)) void loadPulls(rootId, branch, true);
    } finally {
      setRunning(null);
    }
  };

  const pick = (action: GitAction, e: MouseEvent<HTMLButtonElement>, fold?: Fold) => {
    // By the second click of a double click, the next action may be under the pointer.
    if (e.detail > 1) return;
    if (action === "commit" || action === "push") return void run(action);
    // Read before folding tucks the cards away.
    const island = e.currentTarget.closest(".island")?.getBoundingClientRect();
    // The focus goes to the chip, which gets it back on closing: the card is inert by then.
    fold?.(true);
    if (action === "create") {
      if (branch && check.plan) setCreating({ branch, plan: check.plan });
    } else if (island) {
      setFixing({
        // Centred over the chip.
        anchor: new DOMRect(island.x + (island.width - FORM_WIDTH) / 2, island.y, FORM_WIDTH, island.height),
        operation: git.operation,
        branch,
        base: conflictsWith,
        defaultBranch: overview?.defaultBranch ?? null,
        branches: overview?.branches ?? [],
      });
    }
  };

  /** Sends the request as a message of the user's, with the access git needs. */
  const fix = (request: ConflictFix) => {
    setFixing(null);
    const send = async () => {
      if (permission !== "full") await useWorkspace.getState().setThreadPermission(thread.id, "full");
      const now = useWorkspace.getState();
      // A failure was reported; and the message must not go to another thread.
      const raised = permission === "full" || now.threads.find((t) => t.id === thread.id)?.permission === "full";
      if (raised && now.activeThreadId === thread.id) void now.sendMessage(fixConflictsMessage(request));
    };
    full.ask("full", () => void send());
  };

  const files = changed === 1 ? "file" : "files";
  const commits = ahead === 1 ? "commit" : "commits";

  const chips: Record<GitAction, IslandChip> = {
    conflicts: {
      icon: (
        <span className="agent-icon is-failed">
          <TriangleAlert size={12} />
        </span>
      ),
      title: "Conflicts",
      detail: git.operation ? `${git.operation} in progress` : `with ${conflictsWith?.replace(/^origin\//, "")}`,
    },
    commit: {
      icon: <GitCommitHorizontal size={12} />,
      title: "Changes",
      detail: (
        <>
          <RollingNumber key={rootId} value={changed} /> {files}
        </>
      ),
    },
    push: {
      icon: <ArrowUpFromLine size={12} />,
      title: "Unpushed",
      detail: (
        <>
          <RollingNumber key={rootId} value={ahead} /> {commits}
        </>
      ),
    },
    create: { icon: <GitPullRequest size={12} />, title: `Create ${forge.noun}`, detail: null },
  };

  // Git does not start a rebase nor a merge over uncommitted changes to tracked files.
  const blocked = !git.operation && git.working.some((file) => file.status !== "untracked");
  const cards: Record<GitAction, IslandCard> = {
    conflicts: {
      icon: chips.conflicts.icon,
      title: "Fix conflicts",
      status: blocked ? "Commit your changes first" : git.operation ? `${git.operation} in progress` : `with ${conflictsWith}`,
      off: blocked,
    },
    commit: { icon: chips.commit.icon, title: "Commit", status: `${changed} ${files}` },
    push: {
      icon: chips.push.icon,
      title: git.rewritten ? "Force push" : "Push",
      status: git.rewritten ? "Rewritten since the last push" : `${ahead} ${commits}`,
    },
    create: { icon: chips.create.icon, title: chips.create.title, status: `from ${branch}` },
  };

  const first = actions[0];
  // A single action needs no fan: the chip says what it does and does it.
  const only = actions.length === 1 ? first : undefined;

  return (
    <>
      {first ? (
        <Island
          chip={only ? { ...chips[only], title: cards[only].title, icon: running ? <Spinner size={12} /> : chips[only].icon } : chips[first]}
          press={only && { off: running !== null, onClick: (e) => pick(only, e) }}
          actions={only ? [] : actions}
          card={(action, fold) => {
            const { icon, title, status, off } = cards[action];
            const disabled = off || running !== null;
            return (
              <button
                type="button"
                className="island-card-main"
                // Not `disabled`, which would drop the focus.
                aria-disabled={disabled}
                onClick={(e) => !disabled && pick(action, e, fold)}
              >
                <span className="island-icon" aria-hidden>
                  {running === action ? <Spinner size={12} /> : icon}
                </span>
                <span className="island-card-title truncate">{title}</span>
                <span className="island-card-status truncate">{status}</span>
              </button>
            );
          }}
        />
      ) : (
        children
      )}
      {fixing && (
        <Menu
          anchor={fixing.anchor}
          width={FORM_WIDTH}
          className="chat-menu"
          formLabel="Fix conflicts"
          tallest={CONFLICTS_TALLEST}
          onClose={() => setFixing(null)}
        >
          <FixConflictsForm {...fixing} raisesAccess={permission !== "full"} onSubmit={fix} />
        </Menu>
      )}
      {creating && (
        <Suspense fallback={null}>
          <CreatePullRequestDialog rootId={rootId} {...creating} onClose={() => setCreating(null)} />
        </Suspense>
      )}
      {full.dialog}
    </>
  );
}

interface IslandChip {
  icon: ReactNode;
  title: string;
  detail: ReactNode;
}

interface IslandCard {
  icon: ReactNode;
  title: string;
  status: string;
  off?: boolean;
}

interface IslandProps {
  chip: IslandChip;
  press?: IslandPress;
  actions: GitAction[];
  card: (action: GitAction, fold: Fold) => ReactNode;
}

/** Mounted only while there is something to do, so it fades as it goes. */
function Island({ chip, press, actions, card }: IslandProps) {
  const dock = useRef<HTMLDivElement>(null);
  useLeave(dock);

  return (
    <div ref={dock} className="agent-dock">
      <ActionIsland
        label="Git actions"
        {...chip}
        press={press}
        items={actions.map((action, rank) => ({ id: action, rank, content: (fold) => card(action, fold) }))}
        // Only a very short window hides one.
        more={(hidden) => <span className="island-card-more">{hidden} more</span>}
      />
    </div>
  );
}
