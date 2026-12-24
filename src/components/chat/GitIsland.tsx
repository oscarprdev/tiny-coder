import { Suspense, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { gitConversation, gitPipeline } from "../../lib/commands";
import {
  addressCommentsMessage,
  commitMessage,
  fixChecksMessage,
  fixConflictsMessage,
  gitActions,
  type ConflictFix,
  type GitAction,
} from "../../lib/gitActions";
import { MAX_REFERENCES } from "../../lib/messageQueue";
import { isBelow, permissionName } from "../../lib/permission";
import { providerOf } from "../../lib/providers";
import { commentSelection } from "../../lib/references";
import type { CommentSelection, Message, Permission, PullRequestPlan, ThreadSummary } from "../../lib/types";
import { useLeave } from "../../lib/useLeave";
import { useGithub, useGitlab } from "../../store/connections";
import { useForge } from "../../store/forge";
import { useGit, useGitProject } from "../../store/git";
import { useModelFor } from "../../store/models";
import { usePullDialog } from "../../store/pullDialog";
import { useMergedPull, usePulls } from "../../store/pulls";
import { reportError } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { CreatePullRequestDialog } from "../Dialogs";
import { usePullRequestCheck } from "../git/usePullRequestCheck";
import { usePullActions } from "../pulls/usePullActions";
import { Menu } from "../ui/Menu";
import { Spinner } from "../ui/Spinner";
import { ActionIsland, type Fold, type IslandPress } from "./ActionIsland";
import { CONFLICTS_TALLEST, FixConflictsForm, RaiseAccessForm, type ConflictsTarget } from "./FixConflictsForm";
import { gitStep, type GitFacts, type GitStep } from "./gitSteps";
import { permissionFor, useFullAccessGate } from "./PermissionPicker";

const FORM_WIDTH = 260;

/** The actions the agent does with one click, and the access each takes. */
const REQUESTS = {
  checks: { level: "full", title: "Fix checks", why: "to run what failed" },
  comments: { level: "edit", title: "Address comments", why: "to edit the code" },
} as const;

/** What an action asks before it goes, over the chip. */
type Popover = { anchor: DOMRect } & (
  | { action: "conflicts" | "sync" | "update"; title: string; target: ConflictsTarget }
  | { action: keyof typeof REQUESTS }
);

/** A message for the agent. */
interface AgentMessage {
  text: string;
  comments?: CommentSelection[];
  /** Runs once it is saved. */
  onSaved?: () => void;
}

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
 * The next step of the folder's branch in the action island over the composer (`gitActions`): the
 * chip does it, and the other steps possible now fan out. What they open is kept here, outside the
 * island, whose handlers would reach it through React and break the form, and so that it stays as
 * the actions change.
 */
export function GitIsland({ rootId, thread, messages, children }: GitIslandProps) {
  const git = useGitProject(rootId);
  const commit = useGit((s) => s.commit);
  const pull = useGit((s) => s.pull);
  const push = useGit((s) => s.push);
  const forcePush = useGit((s) => s.forcePush);
  const pulls = usePulls((s) => s.byRoot[rootId]);
  const addressed = usePulls((s) => s.addressed[rootId]);
  const reloadPulls = usePulls((s) => s.reload);
  const merged = useMergedPull(rootId);
  const forge = useForge(rootId);
  const github = useGithub((s) => s.status?.state);
  const gitlab = useGitlab((s) => s.status?.state);
  const openSettings = useUi((s) => s.openSettings);
  const showPull = usePullDialog((s) => s.show);
  const lastPermission = useUi((s) => s.lastPermission);
  const permission = permissionFor(thread.permission ?? lastPermission, providerOf(useModelFor(thread)));
  const full = useFullAccessGate();
  const running = useGit((s) => s.running[rootId] ?? null);
  const setRunning = useGit((s) => s.setRunning);
  const [creating, setCreating] = useState<{ branch: string; plan: PullRequestPlan } | null>(null);
  const [popover, setPopover] = useState<Popover | null>(null);

  const overview = git.overview;
  const branch = overview?.branch ?? null;
  const head = overview?.headShort ?? null;
  const onDefault = branch !== null && branch === overview?.defaultBranch;
  const hasUpstream = Boolean(overview?.hasUpstream);
  const changed = git.working.length;
  const ahead = overview?.ahead ?? 0;
  // The changes are only known once the folder was read in full.
  const known = messages !== null && !git.error && git.loadedAt > 0;

  const branchPulls = pulls?.branch === branch ? pulls : undefined;
  const open =
    branchPulls?.items.find((pr) => pr.state === "open") ?? branchPulls?.items.find((pr) => pr.state === "draft");
  // A list read for an older commit says nothing yet of this one.
  const fresh = head !== null && branchPulls?.head === head;
  const current = fresh && Boolean(open?.headSha?.startsWith(head));
  // Just merged from here, before the folder is checked: nothing to open another one for.
  const spent =
    !open && head !== null && Boolean(branchPulls?.items.some((pr) => pr.state === "merged" && pr.headSha?.startsWith(head)));
  // Once merged, only what is not committed is left: the commits and conflicts git still sees are moot.
  const done = merged !== null || spent;

  // The forge may know a newer base than the last fetch. Its answer counts only about the commit
  // checked out: an old one would bring back conflicts already fixed.
  const stuck = head && open?.merge?.state === "conflicts" && open.merge.headSha.startsWith(head) ? open.merge : null;
  const conflictsWith = done ? null : (git.conflictsWith ?? (stuck ? `origin/${stuck.base}` : null));

  const pushed =
    known && !done && ahead === 0 && git.behind === 0 && !git.rewritten && branch !== null && !onDefault && hasUpstream;
  const check = usePullRequestCheck(rootId, branch, pushed && !open && head);
  const connection = overview?.forge === "github" ? github : overview?.forge === "gitlab" ? gitlab : undefined;
  const signedOut = connection === "disconnected" || connection === "expired";
  // With a draft open, "connect" is what it takes to mark it ready.
  const create = !pushed ? null : signedOut ? "connect" : !open && fresh && check.plan ? "create" : null;

  // Pull needs an upstream to take from; without one the agent brings the branch up to date.
  const actions = known
    ? gitActions({
        operation: git.operation,
        branch,
        onDefault,
        merged: done,
        conflictsWith,
        changed,
        ahead,
        behind: git.behind,
        rewritten: git.rewritten,
        create,
        pull: open
          ? {
              state: open.state === "draft" ? "draft" : "open",
              current,
              signedIn: open.messages !== null,
              newer: fresh && open.newer,
              checks: open.checks,
              unresolved: open.messages?.unresolved ?? 0,
              addressed: addressed?.number === open.number ? addressed.count : 0,
              merge: open.merge?.state ?? null,
            }
          : null,
      }).map((action) => (action === "pull" && !hasUpstream ? "sync" : action))
    : [];

  // The form speaks of the branch and state it was opened with.
  useEffect(() => setPopover(null), [branch, git.operation]);

  const run = async (action: GitAction, work: () => Promise<unknown>) => {
    setRunning(rootId, action);
    try {
      await work();
    } catch (e) {
      reportError(e);
    } finally {
      setRunning(rootId, null);
    }
  };

  // The island only asks for these two changes.
  const { act: changePull, dialogs } = usePullActions(rootId, open, () => reloadPulls(rootId), (action, work) =>
    run(action === "merge" ? "merge" : "ready", work),
  );

  /** Sends a request as a message of the user's, with the access it needs. */
  const ask = (level: Permission, action: GitAction, prepare: () => Promise<AgentMessage | null>) => {
    const isActive = () => useWorkspace.getState().activeThreadId === thread.id;
    const send = () =>
      run(action, async () => {
        const request = await prepare();
        // Neither the message nor the access must go to another thread.
        if (!request || !isActive()) return;
        if (isBelow(permission, level)) await useWorkspace.getState().setThreadPermission(thread.id, level);
        const own = useWorkspace.getState().threads.find((t) => t.id === thread.id)?.permission;
        // A failure to raise it was reported.
        if (!isActive() || (isBelow(permission, level) && own !== level)) return;
        void useWorkspace.getState().sendMessage(request.text, [], [], request.comments, request.onSaved);
      });
    full.ask(level, () => void send());
  };

  const fix = (action: GitAction, how: ConflictFix) => {
    setPopover(null);
    ask("full", action, async () => ({ text: fixConflictsMessage(how) }));
  };

  /** The failed jobs are named when they can be read. */
  const checksRequest = async (): Promise<AgentMessage | null> => {
    if (!open?.headSha) return null;
    const groups = await gitPipeline(rootId, open.number, open.headSha).catch(() => []);
    const failed = groups.flatMap((group) => group.stages.flat()).filter((job) => job.status === "failed");
    return { text: fixChecksMessage(forge.ref(open.number), failed.slice(0, 10)) };
  };

  /** The unresolved conversations the agent was not sent yet go with it. */
  const commentsRequest = async (): Promise<AgentMessage | null> => {
    if (!open || !branch) return null;
    const { number } = open;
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
      showPull(rootId, number, "messages");
      return null;
    }
    return { text: addressCommentsMessage(forge.ref(number)), comments: picked.map((p) => p.comment), onSaved: mark };
  };

  const request = (action: keyof typeof REQUESTS) => {
    setPopover(null);
    ask(REQUESTS[action].level, action, action === "checks" ? checksRequest : commentsRequest);
  };

  const pick = (action: GitAction, step: GitStep, e: MouseEvent<HTMLButtonElement>, fold: Fold) => {
    // By the second click of a double click, the next action may be under the pointer.
    if (e.detail > 1 || !messages) return;
    // Read before folding tucks the cards away.
    const island = e.currentTarget.closest(".island")?.getBoundingClientRect();
    if (!island) return;
    // Centred over the chip.
    const anchor = new DOMRect(island.x + (island.width - FORM_WIDTH) / 2, island.y, FORM_WIDTH, island.height);
    // Before something opens: the focus goes to the chip, which gets it back on closing, as the card is inert by then.
    const opens = () => fold(true);
    const form = (action: "conflicts" | "sync" | "update", operation: ConflictsTarget["operation"], base: string | null) => {
      opens();
      const { defaultBranch = null, branches = [] } = overview ?? {};
      const target = { operation, branch, base, defaultBranch, branches };
      setPopover({ anchor, action, title: step.title, target });
    };

    // A rebase halfway detaches HEAD: fixing it is the one thing that needs no branch.
    if (action === "conflicts") return form(action, git.operation, conflictsWith);
    if (!branch) return;

    switch (action) {
      case "commit":
        return void run(action, () => commit(rootId, branch, commitMessage(messages)));
      case "pull":
        return void run(action, () => pull(rootId, branch));
      case "push":
        return void run(action, () => (git.rewritten ? forcePush : push)(rootId, branch));
      case "sync":
        return form(action, null, `origin/${branch}`);
      case "update":
        return form(action, null, open?.merge ? `origin/${open.merge.base}` : null);
      case "checks":
      case "comments":
        if (!isBelow(permission, REQUESTS[action].level)) return request(action);
        opens();
        return setPopover({ anchor, action });
      case "ready":
        return changePull("ready");
      case "merge":
        opens();
        return changePull("merge");
      case "connect":
        opens();
        return openSettings("git");
      case "create":
        opens();
        return check.plan && setCreating({ branch, plan: check.plan });
      case "view":
      case "resolve": {
        if (!open) return;
        opens();
        const tab = open.checks === "failed" || open.checks === "running" ? "pipeline" : "description";
        return showPull(rootId, open.number, action === "resolve" ? "messages" : tab);
      }
    }
  };

  const facts: GitFacts = {
    forge,
    rootId,
    branch,
    operation: git.operation,
    conflictsWith,
    changed,
    dirty: git.working.some((file) => file.status !== "untracked"),
    ahead,
    behind: git.behind,
    rewritten: git.rewritten,
    pull: open,
    current,
  };
  const steps = actions.map((action) => ({ action, step: gitStep(action, facts) }));
  const [next, ...others] = steps;
  const waiting = running !== null;

  return (
    <>
      {next ? (
        <Island
          chip={{
            icon: waiting ? <Spinner size={12} /> : next.step.icon,
            title: next.step.title,
            detail: next.step.detail,
            hint: next.step.hint,
          }}
          press={{ off: waiting || Boolean(next.step.off), onClick: (e, fold) => pick(next.action, next.step, e, fold) }}
          cards={others.map(({ action, step }) => ({
            id: action,
            content: (fold) => {
              const disabled = step.off || waiting;
              return (
                <button
                  type="button"
                  className="island-card-main"
                  title={step.hint}
                  // Not `disabled`, which would drop the focus.
                  aria-disabled={disabled}
                  onClick={(e) => !disabled && pick(action, step, e, fold)}
                >
                  <span className="island-icon" aria-hidden>
                    {running === action ? <Spinner size={12} /> : step.icon}
                  </span>
                  <span className="island-card-title truncate">{step.title}</span>
                  <span className="island-card-status truncate">{step.status}</span>
                </button>
              );
            },
          }))}
        />
      ) : (
        children
      )}
      {popover && (
        <Menu
          anchor={popover.anchor}
          width={FORM_WIDTH}
          className="chat-menu"
          formLabel={"title" in popover ? popover.title : REQUESTS[popover.action].title}
          tallest={"title" in popover ? CONFLICTS_TALLEST : undefined}
          onClose={() => setPopover(null)}
        >
          {"title" in popover ? (
            <FixConflictsForm
              {...popover.target}
              title={popover.title}
              raisesAccess={permission !== "full"}
              onSubmit={(how) => fix(popover.action, how)}
            />
          ) : (
            <RaiseAccessForm
              title={REQUESTS[popover.action].title}
              note={`Switches this thread to ${permissionName(REQUESTS[popover.action].level)}, ${REQUESTS[popover.action].why}.`}
              onSubmit={() => request(popover.action)}
            />
          )}
        </Menu>
      )}
      {creating && (
        <Suspense fallback={null}>
          <CreatePullRequestDialog rootId={rootId} {...creating} onClose={() => setCreating(null)} />
        </Suspense>
      )}
      {dialogs}
      {full.dialog}
    </>
  );
}

interface IslandProps {
  chip: { icon: ReactNode; title: string; detail: ReactNode; hint?: string };
  press: IslandPress;
  cards: { id: GitAction; content: (fold: Fold) => ReactNode }[];
}

/** Mounted only while there is something to do, so it fades as it goes. */
function Island({ chip, press, cards }: IslandProps) {
  const dock = useRef<HTMLDivElement>(null);
  useLeave(dock);

  return (
    <div ref={dock} className="agent-dock">
      <ActionIsland
        label="Git actions"
        {...chip}
        press={press}
        items={cards.map((card, rank) => ({ ...card, rank }))}
        // Only a very short window hides one.
        more={(hidden) => <span className="island-card-more">{hidden} more</span>}
      />
    </div>
  );
}
