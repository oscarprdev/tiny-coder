import { useCallback, useEffect, useRef, useState } from "react";
import { Ellipsis, ExternalLink, GitMerge, Workflow } from "lucide-react";
import { gitPullRequestAction, openLink } from "../../lib/commands";
import type { Mergeability, PullAction, PullRequest } from "../../lib/types";
import { useGitProject } from "../../store/git";
import { usePulls } from "../../store/pulls";
import { reportError, useToasts } from "../../store/toasts";
import { placeLabel } from "../../store/workspace";
import { MergeDialog } from "../git/MergeDialog";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { PullRequestIcon } from "../ui/PullRequestIcon";
import { PipelineDialog } from "./PipelineDialog";

const ACTIONS: Record<PullAction, { label: string; done: string; failed: string }> = {
  ready: { label: "Ready for review", done: "Marked ready for review", failed: "Ready for review failed" },
  draft: { label: "Convert to draft", done: "Converted to draft", failed: "Convert to draft failed" },
  close: { label: "Close pull request", done: "Closed pull request", failed: "Close failed" },
  reopen: { label: "Reopen pull request", done: "Reopened pull request", failed: "Reopen failed" },
};

/** The state changes offered for each state; a merged one has none. */
const STATE_ACTIONS: Record<string, PullAction[]> = {
  open: ["draft", "close"],
  draft: ["ready", "close"],
  closed: ["reopen"],
};

/** GitHub works out whether a pull request can be merged after it is asked: ask again this soon, this often. */
const CHECKING_DELAY = 3000;
const CHECKING_TRIES = 3;

/** Why an open pull request can't be merged now; undefined when it can. */
function mergeBlocker(merge: Mergeability | null): string | undefined {
  switch (merge?.state) {
    case "ready":
    case "unstable":
      return undefined;
    case "blocked":
      return "Needs a review or a required check";
    case "behind":
      return `Behind ${merge.base}`;
    case "conflicts":
      return `Conflicts with ${merge.base}`;
    case "checking":
      return "GitHub is still checking";
    default:
      return "Couldn't read its merge status";
  }
}

/** The overview's "Pull requests": the ones opened from the folder's branch. A click opens it on GitHub. */
export function PullRequests({ rootId }: { rootId: string }) {
  const git = useGitProject(rootId);
  const load = usePulls((s) => s.load);
  const entry = usePulls((s) => s.byRoot[rootId]);
  const branch = git.overview?.branch ?? null;
  const ahead = git.overview?.ahead ?? 0;
  const hasUpstream = git.overview?.hasUpstream ?? false;

  // A new branch, or a push (which is what usually opens one), asks GitHub again.
  useEffect(() => {
    if (branch) void load(rootId, branch, true);
  }, [rootId, branch, ahead, hasUpstream, load]);
  // Coming back to the window re-reads at most once a minute.
  useEffect(() => {
    if (branch) void load(rootId, branch);
  }, [rootId, branch, git.loadedAt, load]);

  const reload = useCallback(() => {
    if (branch) void load(rootId, branch, true);
  }, [rootId, branch, load]);

  const items = entry && entry.branch === branch ? entry.items : [];
  const loadedAt = entry?.loadedAt ?? 0;
  const checking = items.some((pr) => pr.merge?.state === "checking");
  const tries = useRef(0);
  useEffect(() => {
    if (!checking) tries.current = 0;
    if (!checking || tries.current >= CHECKING_TRIES) return;
    const timer = window.setTimeout(() => {
      tries.current += 1;
      reload();
    }, CHECKING_DELAY);
    return () => window.clearTimeout(timer);
  }, [checking, loadedAt, reload]);

  if (items.length === 0) return null;

  return (
    <section className="overview-section" aria-label="Pull requests">
      <div className="overview-title">Pull requests</div>
      <HoverList className="overview-list">
        {items.map((pr) => (
          <PullRequestRow key={`${rootId}:${pr.number}`} rootId={rootId} pr={pr} reload={reload} />
        ))}
      </HoverList>
    </section>
  );
}

interface PullRequestRowProps {
  rootId: string;
  pr: PullRequest;
  /** Reads the list again. */
  reload: () => void;
}

function PullRequestRow({ rootId, pr, reload }: PullRequestRowProps) {
  const menu = useMenuAnchor();
  const [confirmClose, setConfirmClose] = useState(false);
  const [showPipeline, setShowPipeline] = useState(false);
  const [showMerge, setShowMerge] = useState(false);
  const [busy, setBusy] = useState(false);
  const ready = pr.merge?.state === "ready";

  const open = () => void openLink(pr.url).catch(reportError);

  const run = async (action: PullAction) => {
    setBusy(true);
    const where = placeLabel(rootId, `#${pr.number}`);
    try {
      await gitPullRequestAction(rootId, pr.number, action);
      useToasts.getState().show(ACTIONS[action].done, where);
    } catch (e) {
      reportError(e, `${ACTIONS[action].failed} · ${where}`);
    } finally {
      setBusy(false);
      reload();
    }
  };

  const actions = STATE_ACTIONS[pr.state] ?? [];

  return (
    <>
      <div className={`pr-row hover-item${ready ? " is-ready" : ""}`} onContextMenu={(e) => menu.openAt(e, "pointer")}>
        <button type="button" className="overview-row" title={`#${pr.number} ${pr.title}`} onClick={open}>
          <PullRequestIcon state={pr.state} size={15} checks={pr.checks} ready={ready} />
          <span className="truncate">{pr.title}</span>
        </button>
        {ready && (
          <button type="button" className="pr-merge" aria-label={`Merge #${pr.number}`} disabled={busy} onClick={() => setShowMerge(true)}>
            Merge
          </button>
        )}
        <div className="row-actions">
          <IconButton label="More" size="sm" onClick={(e) => menu.openAt(e)}>
            <Ellipsis size={14} />
          </IconButton>
        </div>
      </div>

      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={menu.close}>
          <MenuItem
            icon={<Workflow size={14} />}
            label="View pipeline"
            onSelect={() => {
              menu.close();
              setShowPipeline(true);
            }}
          />
          <MenuItem
            icon={<ExternalLink size={14} />}
            label="Open on GitHub"
            onSelect={() => {
              menu.close();
              open();
            }}
          />
          {actions.length > 0 && <MenuSeparator />}
          {pr.state === "open" && (
            <MenuItem
              icon={<GitMerge size={14} />}
              label="Merge pull request"
              disabled={busy}
              disabledReason={mergeBlocker(pr.merge)}
              onSelect={() => {
                menu.close();
                setShowMerge(true);
              }}
            />
          )}
          {actions.map((action) => (
            <MenuItem
              key={action}
              icon={<PullRequestIcon state={action === "close" ? "closed" : action === "draft" ? "draft" : "open"} />}
              label={ACTIONS[action].label}
              danger={action === "close"}
              disabled={busy}
              onSelect={() => {
                menu.close();
                if (action === "close") setConfirmClose(true);
                else void run(action);
              }}
            />
          ))}
        </Menu>
      )}

      {confirmClose && (
        <ConfirmDialog
          title="Close pull request?"
          body={`#${pr.number} ${pr.title}`}
          confirmLabel="Close pull request"
          danger
          onConfirm={() => {
            setConfirmClose(false);
            void run("close");
          }}
          onClose={() => setConfirmClose(false)}
        />
      )}

      {showMerge && pr.merge && (
        <MergeDialog rootId={rootId} pr={pr} merge={pr.merge} onDone={reload} onClose={() => setShowMerge(false)} />
      )}

      {showPipeline && (
        <PipelineDialog rootId={rootId} pr={pr} onReloaded={reload} onClose={() => setShowPipeline(false)} />
      )}
    </>
  );
}
