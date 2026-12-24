import { Suspense, useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { GitMerge, GitPullRequest } from "lucide-react";
import { commitMessage, fixConflictsMessage, gitActions, type ConflictFix, type GitAction } from "../../lib/gitActions";
import { isFormStale, takesForm, type IslandRequest } from "../../lib/islandView";
import { isBelow, permissionName } from "../../lib/permission";
import { providerOf } from "../../lib/providers";
import type { Message, Permission, PullRequestPlan, ThreadSummary } from "../../lib/types";
import { useGithub, useGitlab } from "../../store/connections";
import { useForge } from "../../store/forge";
import { useGit, useGitProject } from "../../store/git";
import { registerIsland } from "../../store/islandForms";
import { useAgentWindow } from "../../store/agentWindow";
import { useModelFor } from "../../store/models";
import { usePullDialog } from "../../store/pullDialog";
import { useMergedPull, usePulls } from "../../store/pulls";
import { reportError } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { CreatePullRequestForm } from "../Dialogs";
import { MergeForm } from "../git/MergeDialog";
import { usePullRequestCheck } from "../git/usePullRequestCheck";
import { usePullActions } from "../pulls/usePullActions";
import { Spinner } from "../ui/Spinner";
import { AllowAccessForm, FixConflictsForm, RaiseAccessForm, type ConflictsTarget } from "./FixConflictsForm";
import { checksRequest, commentsRequest, type AgentMessage } from "./gitRequests";
import { gitStep, type GitFacts, type GitStep } from "./gitSteps";
import type { IslandPanel, IslandView } from "./islandTypes";
import { FULL_ACCESS, permissionFor } from "./PermissionPicker";

const FORM_WIDTH = 320;
/** Creating a pull request has far more to fill in. */
const CREATE_WIDTH = 560;

/** The actions the agent does with one click, and the access each takes. */
const REQUESTS = {
  checks: { level: "full", title: "Fix checks", why: "to run what failed" },
  comments: { level: "edit", title: "Address comments", why: "to edit the code" },
} as const;

/** What an action asks before it goes, in the island's panel. */
type Form = { icon: ReactNode } & (
  | { action: "conflicts" | "sync" | "update"; title: string; target: ConflictsTarget }
  | { action: keyof typeof REQUESTS }
  | { action: "merge"; number: number }
  | { action: "create"; branch: string; plan: PullRequestPlan }
  /** Full access was never allowed: `then` goes on with what waits for it. */
  | { action: "allow"; then: () => void }
);

interface GitViewInput {
  /** The folder of the open thread: a project or a worktree id. */
  rootId: string;
  thread: ThreadSummary;
  /** The thread's messages, once there is an answer to act on; else there are no actions. */
  messages: Message[] | null;
  /** No agent works nor asks: else nothing is read, and what was open is dropped. */
  quiet: boolean;
  /** A sub-agent is open over it. */
  covered: boolean;
  /** The island sits over a chat, so a form can be asked for from elsewhere. */
  docked: boolean;
}

/**
 * The next steps of the folder's branch (`gitActions`): the chip does the first, the others possible
 * now sit beside it in a row, and one that asks first grows the chip into its form. It also takes
 * the forms asked from elsewhere (`askIsland`), with or without a next step of its own.
 */
export function useGitView({ rootId, thread, messages, quiet, covered, docked }: GitViewInput): IslandView | null {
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
  const fullAccessAck = useUi((s) => s.fullAccessAck);
  const acknowledgeFullAccess = useUi((s) => s.acknowledgeFullAccess);
  const running = useGit((s) => s.running[rootId] ?? null);
  const setRunning = useGit((s) => s.setRunning);
  const [form, setForm] = useState<Form | null>(null);

  const overview = git.overview;
  const branch = overview?.branch ?? null;
  const head = overview?.headShort ?? null;
  const onDefault = branch !== null && branch === overview?.defaultBranch;
  const hasUpstream = Boolean(overview?.hasUpstream);
  const changed = git.working.length;
  const ahead = overview?.ahead ?? 0;
  // The changes are only known once the folder was read in full.
  const known = quiet && messages !== null && !git.error && git.loadedAt > 0;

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

  // A form speaks of the branch and state it was opened with.
  useEffect(() => setForm(null), [branch, git.operation]);
  const mergeable = branchPulls?.items.filter((pr) => pr.state === "open" && pr.merge) ?? [];
  // The one being asked about, which may not be the branch's first.
  const asked = form?.action === "merge" ? mergeable.find((pr) => pr.number === form.number) : undefined;
  // Nothing comes back by surprise after an agent's turn, a sub-agent, or what it was about.
  const stale =
    form !== null &&
    isFormStale({
      standalone: form.action === "merge" || form.action === "create",
      quiet,
      covered,
      actions: actions.length,
      gone: form.action === "merge" && !asked,
    });
  useEffect(() => {
    if (stale) setForm(null);
  }, [stale]);

  const take = (request: IslandRequest) => {
    const taker = {
      rootId,
      branch,
      ready: docked && quiet && !git.error && git.loadedAt > 0,
      mergeable: mergeable.map((pr) => pr.number),
    };
    if (!takesForm(taker, request)) return false;
    // A finished sub-agent open over the island would hide the form.
    useAgentWindow.getState().close();
    setForm(
      request.action === "merge"
        ? { action: "merge", number: request.number, icon: <GitMerge size={12} /> }
        : { action: "create", branch: request.branch, plan: request.plan, icon: <GitPullRequest size={12} /> },
    );
    return true;
  };
  useEffect(() => registerIsland(take));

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

  // The island asks for these two changes, and asks about a merge itself.
  const changes = usePullActions(rootId, asked ?? open, () => reloadPulls(rootId), (action, work) =>
    run(action === "merge" ? "merge" : "ready", work),
  );

  /** Sends a request as a message of the user's, with the access it needs. */
  const ask = (level: Permission, action: GitAction, icon: ReactNode, prepare: () => Promise<AgentMessage | null>) => {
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
    if (level === "full" && !fullAccessAck) return setForm({ action: "allow", icon, then: () => void send() });
    setForm(null);
    void send();
  };

  const fix = (action: GitAction, icon: ReactNode, how: ConflictFix) =>
    ask("full", action, icon, async () => ({ text: fixConflictsMessage(how) }));

  const request = (action: keyof typeof REQUESTS, icon: ReactNode) => {
    ask(REQUESTS[action].level, action, icon, async () => {
      if (!open) return null;
      if (action === "checks") return checksRequest(rootId, forge, open);
      if (!branch) return null;
      return commentsRequest(rootId, forge, branch, open, () => showPull(rootId, open.number, "messages"));
    });
  };

  const pick = (action: GitAction, step: GitStep, e: MouseEvent<HTMLButtonElement>) => {
    // By the second click of a double click, the next action may be under the pointer.
    if (e.detail > 1 || !messages) return;
    const conflicts = (action: "conflicts" | "sync" | "update", operation: ConflictsTarget["operation"], base: string | null) => {
      const { defaultBranch = null, branches = [] } = overview ?? {};
      const target = { operation, branch, base, defaultBranch, branches };
      setForm({ icon: step.icon, action, title: step.title, target });
    };

    // A rebase halfway detaches HEAD: fixing it is the one thing that needs no branch.
    if (action === "conflicts") return conflicts(action, git.operation, conflictsWith);
    if (!branch) return;

    switch (action) {
      case "commit":
        return void run(action, () => commit(rootId, branch, commitMessage(messages)));
      case "pull":
        return void run(action, () => pull(rootId, branch));
      case "push":
        return void run(action, () => (git.rewritten ? forcePush : push)(rootId, branch));
      case "sync":
        return conflicts(action, null, `origin/${branch}`);
      case "update":
        return conflicts(action, null, open?.merge ? `origin/${open.merge.base}` : null);
      case "checks":
      case "comments": {
        const { level } = REQUESTS[action];
        // Never allowed yet, the question about Full access says the switch itself.
        const asks = isBelow(permission, level) && !(level === "full" && !fullAccessAck);
        return asks ? setForm({ icon: step.icon, action }) : request(action, step.icon);
      }
      case "ready":
        return changes.act("ready");
      case "merge":
        if (!open?.merge) return;
        return setForm({ icon: step.icon, action, number: open.number });
      case "connect":
        return openSettings("git");
      case "create":
        return check.plan && setForm({ icon: step.icon, action, branch, plan: check.plan });
      case "view":
      case "resolve": {
        if (!open) return;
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

  const panelOf = (form: Form): IslandPanel | undefined => {
    let id: string = form.action;
    let title: string;
    let detail: string | null = null;
    let width = FORM_WIDTH;
    // A click elsewhere loses nothing of the short forms.
    let outside = true;
    let content: ReactNode;
    const close = () => setForm(null);
    if (form.action === "merge") {
      if (!asked?.merge) return;
      const { number } = form;
      // Another pull request is another form.
      id = `merge:${number}`;
      title = "Merge";
      detail = forge.ref(number);
      content = (
        <MergeForm
          forge={forge}
          pr={asked}
          merge={asked.merge}
          unpushed={changes.unpushed}
          busy={changes.busy === "merge"}
          onMerge={(method) =>
            void changes
              .merge(method)
              .then(() => setForm((now) => (now?.action === "merge" && now.number === number ? null : now)))
          }
          onClose={close}
        />
      );
    } else if (form.action === "create") {
      title = `Create ${forge.noun}`;
      detail = form.branch;
      width = CREATE_WIDTH;
      // It stays while the user looks in the chat for what to write.
      outside = false;
      content = (
        <Suspense fallback={null}>
          <CreatePullRequestForm
            rootId={rootId}
            branch={form.branch}
            plan={form.plan}
            // It may be done only after another form took its place.
            onClose={() => setForm((now) => (now?.action === "create" ? null : now))}
          />
        </Suspense>
      );
    } else if (form.action === "allow") {
      title = FULL_ACCESS.title;
      content = (
        <AllowAccessForm
          body={FULL_ACCESS.body}
          confirm={FULL_ACCESS.confirm}
          onAllow={() => {
            acknowledgeFullAccess();
            close();
            form.then();
          }}
          onCancel={close}
        />
      );
    } else if ("title" in form) {
      title = form.title;
      content = (
        <FixConflictsForm
          {...form.target}
          title={form.title}
          raisesAccess={permission !== "full"}
          onSubmit={(how) => fix(form.action, form.icon, how)}
        />
      );
    } else {
      const { level, why } = REQUESTS[form.action];
      title = REQUESTS[form.action].title;
      content = (
        <RaiseAccessForm
          title={title}
          note={`Switches this thread to ${permissionName(level)}, ${why}.`}
          onSubmit={() => request(form.action, form.icon)}
        />
      );
    }
    return {
      id: `git:${id}`,
      label: title,
      face: { key: `form:${id}`, icon: form.icon, title, detail },
      room: "flow",
      width,
      content,
      onClose: close,
      byUser: true,
      outside,
    };
  };

  /** One action of the row: the chip's, or one beside it. */
  const segment = ({ action, step }: (typeof steps)[number]) => {
    // What runs spins in its own place; the first one does when what runs is offered no more.
    const spins = running === action || (waiting && action === next?.action && !actions.includes(running));
    return {
      icon: spins ? <Spinner size={12} /> : step.icon,
      off: waiting || Boolean(step.off),
      dim: Boolean(step.off),
      onClick: (e: MouseEvent<HTMLButtonElement>) => pick(action, step, e),
    };
  };
  // In a row, a tooltip says what there may be no room for.
  const hintOf = (step: GitStep) => (others.length > 0 ? (step.hint ?? step.status) : step.hint);

  const panel = form && !stale ? panelOf(form) : undefined;
  if (!next) {
    // A form asked from elsewhere, with no step of the island's own to grow from.
    return panel ? { label: "Git actions", face: panel.face, items: [], panel } : null;
  }
  const { icon, ...press } = segment(next);
  return {
    label: "Git actions",
    face: { key: next.action, icon, title: next.step.title, detail: next.step.detail },
    hint: hintOf(next.step),
    press,
    beside: others.map((other) => ({
      ...segment(other),
      id: other.action,
      title: other.step.title,
      detail: other.step.detail,
      hint: hintOf(other.step),
    })),
    items: [],
    panel,
  };
}
