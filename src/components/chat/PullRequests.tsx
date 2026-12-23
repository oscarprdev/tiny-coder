import { useCallback, useEffect } from "react";
import { Ellipsis, ExternalLink, FileText, GitCommitHorizontal, GitMerge, MessageSquare, TriangleAlert, Workflow } from "lucide-react";
import { openLink } from "../../lib/commands";
import type { ForgeWords } from "../../lib/forge";
import type { PullAction, PullRequest } from "../../lib/types";
import { useWhileChecking } from "../../lib/useWhileChecking";
import { useGithub, useGitlab } from "../../store/connections";
import { useForge } from "../../store/forge";
import { useGitProject } from "../../store/git";
import { usePullDialog, type PullTab } from "../../store/pullDialog";
import { usePulls } from "../../store/pulls";
import { reportError } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { mergeBlocker, usePullActions } from "../pulls/usePullActions";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { PullRequestIcon } from "../ui/PullRequestIcon";
import { Spinner } from "../ui/Spinner";

/** The state changes offered for each state; a merged one has none. */
const STATE_ACTIONS: Record<string, PullAction[]> = {
  open: ["draft", "close"],
  draft: ["ready", "close"],
  closed: ["reopen"],
};

/** The overview's "Pull requests" (or "Merge requests"): the ones opened from the folder's branch. A click opens its dialog. */
export function PullRequests({ rootId }: { rootId: string }) {
  const git = useGitProject(rootId);
  const forge = useForge(rootId);
  const load = usePulls((s) => s.load);
  const entry = usePulls((s) => s.byRoot[rootId]);
  const branch = git.overview?.branch ?? null;
  const ahead = git.overview?.ahead ?? 0;
  const hasUpstream = git.overview?.hasUpstream ?? false;
  // A sign-in that no longer works hides a private repository's list without a word.
  const githubExpired = useGithub((s) => s.status?.state === "expired");
  const gitlabExpired = useGitlab((s) => s.status?.state === "expired");
  const known = git.overview?.forge ?? null;
  const expired = known === "github" ? githubExpired : known === "gitlab" && gitlabExpired;
  const openSettings = useUi((s) => s.openSettings);

  // A new branch, or a push (which is what usually opens one), asks the forge again.
  useEffect(() => {
    if (branch) void load(rootId, branch, true);
  }, [rootId, branch, ahead, hasUpstream, load]);
  // Coming back to the window re-reads at most once a minute.
  useEffect(() => {
    if (branch) void load(rootId, branch);
  }, [rootId, branch, git.loadedAt, load]);

  const reload = useCallback(async () => {
    if (branch) await load(rootId, branch, true);
  }, [rootId, branch, load]);

  const items = entry && entry.branch === branch ? entry.items : [];
  useWhileChecking(
    items.some((pr) => pr.merge?.state === "checking"),
    entry?.loadedAt,
    reload,
  );

  if (items.length === 0 && !expired) return null;

  return (
    <section className="overview-section" aria-label={`${forge.title}s`}>
      <div className="overview-title">{forge.title}s</div>
      <HoverList className="overview-list">
        {items.map((pr) => (
          <PullRequestRow key={`${rootId}:${pr.number}`} forge={forge} rootId={rootId} pr={pr} reload={reload} />
        ))}
        {expired && (
          <button type="button" className="overview-row hover-item" onClick={() => openSettings(forge.id)}>
            <TriangleAlert size={14} />
            <span>Reconnect {forge.name}</span>
          </button>
        )}
      </HoverList>
    </section>
  );
}

interface PullRequestRowProps {
  forge: ForgeWords;
  rootId: string;
  pr: PullRequest;
  /** Reads the list again. */
  reload: () => Promise<void>;
}

function PullRequestRow({ forge, rootId, pr, reload }: PullRequestRowProps) {
  const menu = useMenuAnchor();
  const showDialog = usePullDialog((s) => s.show);
  const { busy, act, dialogs } = usePullActions(rootId, pr, reload);
  const ready = pr.merge?.state === "ready";
  const actions = STATE_ACTIONS[pr.state] ?? [];
  const total = pr.messages?.total ?? 0;
  const unresolved = pr.messages?.unresolved ?? 0;

  const show = (tab: PullTab) => showDialog(rootId, pr.number, tab);
  /** A menu item's action: the menu closes first. */
  const pick = (action: () => void) => () => {
    menu.close();
    action();
  };

  return (
    <>
      <div className={`pr-row hover-item${ready ? " is-ready" : ""}`} onContextMenu={(e) => menu.openAt(e, "pointer")}>
        <button type="button" className="overview-row" title={`${forge.ref(pr.number)} ${pr.title}`} onClick={() => show("description")}>
          {busy ? <Spinner size={15} /> : <PullRequestIcon state={pr.state} size={15} checks={pr.checks} ready={ready} />}
          <span className="truncate">{pr.title}</span>
        </button>
        {ready && (
          <button
            type="button"
            className="pr-merge"
            aria-label={`Merge ${forge.ref(pr.number)}`}
            disabled={busy !== null}
            onClick={() => act("merge")}
          >
            Merge
          </button>
        )}
        <div className="row-actions">
          <IconButton label="More" size="sm" onClick={(e) => menu.openAt(e)}>
            <Ellipsis size={14} />
          </IconButton>
        </div>
      </div>
      {total > 0 && (
        <button
          type="button"
          className="overview-row hover-item pr-messages"
          aria-label={`See messages of ${forge.ref(pr.number)}`}
          title={unresolved > 0 ? `${unresolved} unresolved` : undefined}
          onClick={() => show("messages")}
        >
          <MessageSquare size={14} />
          <span>See messages</span>
          <span className={`tab-count${unresolved > 0 ? " is-unresolved" : ""}`}>{total}</span>
        </button>
      )}

      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={menu.close}>
          <MenuItem icon={<FileText size={14} />} label="View description" onSelect={pick(() => show("description"))} />
          <MenuItem icon={<MessageSquare size={14} />} label="See messages" onSelect={pick(() => show("messages"))} />
          <MenuItem icon={<GitCommitHorizontal size={14} />} label="See commits" onSelect={pick(() => show("commits"))} />
          <MenuItem icon={<Workflow size={14} />} label="View pipelines" onSelect={pick(() => show("pipeline"))} />
          <MenuItem
            icon={<ExternalLink size={14} />}
            label={forge.openLabel}
            onSelect={pick(() => void openLink(pr.url).catch(reportError))}
          />
          {actions.length > 0 && <MenuSeparator />}
          {pr.state === "open" && (
            <MenuItem
              icon={<GitMerge size={14} />}
              label={forge.mergeItem}
              disabled={busy !== null}
              disabledReason={mergeBlocker(pr.merge, forge)}
              onSelect={pick(() => act("merge"))}
            />
          )}
          {actions.map((action) => (
            <MenuItem
              key={action}
              icon={<PullRequestIcon state={action === "close" ? "closed" : action === "draft" ? "draft" : "open"} />}
              label={forge.actions[action].label}
              danger={action === "close"}
              disabled={busy !== null}
              onSelect={pick(() => act(action))}
            />
          ))}
        </Menu>
      )}
      {dialogs}
    </>
  );
}
