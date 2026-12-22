import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Ellipsis, ExternalLink, RefreshCw, X } from "lucide-react";
import { gitConversation, gitPullRequestDetails, openLink } from "../../lib/commands";
import type { ChecksState, Conversation, MessageCount, PullRequest } from "../../lib/types";
import { useEscape } from "../../lib/useEscape";
import { useRemote } from "../../lib/useRemote";
import { useWhileChecking } from "../../lib/useWhileChecking";
import { usePullDialog, type PullTab } from "../../store/pullDialog";
import { usePulls } from "../../store/pulls";
import { reportError } from "../../store/toasts";
import { PipelineTab } from "../chat/PipelineDialog";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { PullRequestIcon } from "../ui/PullRequestIcon";
import { Spinner } from "../ui/Spinner";
import { Switch } from "../ui/Switch";
import { useTooltip } from "../ui/Tooltip";
import { DescriptionTab } from "./DescriptionTab";
import { MessagesTab } from "./MessagesTab";
import { mergeBlocker, PULL_ACTIONS, usePullActions } from "./usePullActions";

/** Everything about one pull request: its description, its messages and its pipeline. */
export function PullRequestDialog() {
  const open = usePullDialog((s) => s.open);
  if (!open) return null;
  return <Dialog key={`${open.rootId}:${open.number}`} rootId={open.rootId} number={open.number} tab={open.tab} focus={open.focus} />;
}

/** The same numbers the overview shows, from the messages themselves. */
function countMessages({ items }: Conversation): MessageCount {
  return {
    total: items.reduce((n, item) => n + item.messages.length, 0),
    unresolved: items.filter((item) => item.code && !item.resolved).length,
  };
}

interface DialogProps {
  rootId: string;
  number: number;
  tab: PullTab;
  focus: string | null;
}

function Dialog({ rootId, number, tab, focus }: DialogProps) {
  const close = usePullDialog((s) => s.close);
  const setTab = usePullDialog((s) => s.setTab);
  const reloadList = usePulls((s) => s.reload);
  // Shows at once while the pull request itself is read.
  const listed = usePulls((s) => s.byRoot[rootId]?.items.find((pr) => pr.number === number));
  const readDetails = useCallback(() => gitPullRequestDetails(rootId, number), [rootId, number]);
  const readMessages = useCallback(() => gitConversation(rootId, number), [rootId, number]);
  const details = useRemote(readDetails);
  const conversation = useRemote(readMessages);
  /** Tabs opened so far: they stay mounted, so going back finds them as they were. */
  const [visited, setVisited] = useState<PullTab[]>([tab]);
  /** Bumped by Refresh, for the pipeline, which reads itself. */
  const [refreshSeq, setRefreshSeq] = useState(0);
  const dialog = useRef<HTMLDivElement>(null);
  const menu = useMenuAnchor();

  const pull = details.data;
  const known = pull ?? listed;
  const messages = conversation.data ? countMessages(conversation.data) : (listed?.messages ?? null);
  const pr = known && { ...known, messages };

  const { reload: reloadDetails } = details;
  const { reload: reloadConversation } = conversation;
  const reload = useCallback(async () => {
    await Promise.all([reloadDetails(), reloadList(rootId)]);
  }, [reloadDetails, reloadList, rootId]);
  const reloadMessages = useCallback(async () => {
    // What can be merged depends on them too, when the repository asks for resolved threads.
    await Promise.all([reloadConversation(), reload()]);
  }, [reloadConversation, reload]);
  const onPipelineRead = useCallback(() => void reloadList(rootId), [reloadList, rootId]);

  const { busy, act, dialogs } = usePullActions(rootId, pr, reload);
  useWhileChecking(pull?.merge?.state === "checking", pull, reload);
  useEscape(close);
  useEffect(() => dialog.current?.focus(), []);

  const pick = (next: PullTab) => {
    setVisited((tabs) => (tabs.includes(next) ? tabs : [...tabs, next]));
    setTab(next);
  };

  const refresh = () => {
    void reloadMessages();
    setRefreshSeq((n) => n + 1);
  };

  const url = pr?.url;
  const isOpen = pr?.state === "open" || pr?.state === "draft";
  const isDraft = busy === "draft" || (pr?.state === "draft" && busy !== "ready");
  const canEdit = pull?.canEdit ?? false;
  const loading = details.loading || conversation.loading;

  const tabs: { id: PullTab; label: ReactNode }[] = [
    { id: "description", label: "Description" },
    { id: "messages", label: <MessagesLabel count={messages} /> },
    // The list is read again with every read of the pipeline, so its mark is the newest.
    { id: "pipeline", label: <PipelineLabel checks={(listed ?? pull)?.checks ?? null} /> },
  ];

  const panel = (id: PullTab, content: ReactNode) =>
    visited.includes(id) && (
      <div key={id} id={`pull-panel-${id}`} className={`pull-body is-${id}`} role="tabpanel" aria-labelledby={`pull-tab-${id}`} hidden={tab !== id}>
        {content}
      </div>
    );

  return (
    <>
      <div className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
        <div
          ref={dialog}
          className="dialog pull-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={`Pull request #${number}`}
          tabIndex={-1}
        >
          <header className="pull-head">
            <PullRequestIcon state={pr?.state ?? null} size={17} ready={pr?.merge?.state === "ready"} />
            <h3 className="truncate" title={pr?.title}>
              {pr?.title ?? "Pull request"}
            </h3>
            <span className="text-3">#{number}</span>
            {(pr?.state === "merged" || pr?.state === "closed") && (
              <span className="badge">{pr.state === "merged" ? "Merged" : "Closed"}</span>
            )}
            <div className="flex-1" />
            {isOpen && (
              <label className="dialog-toggle">
                Draft
                <Switch
                  label="Draft"
                  checked={isDraft}
                  disabled={!canEdit || busy !== null}
                  onChange={(on) => act(on ? "draft" : "ready")}
                />
              </label>
            )}
            {pr?.state === "open" && <MergeButton pr={pr} disabled={busy !== null} onMerge={() => act("merge")} />}
            <IconButton label="More" disabled={!pr} onClick={(e) => menu.openAt(e)}>
              <Ellipsis size={15} />
            </IconButton>
            <IconButton label="Refresh" disabled={loading} onClick={refresh}>
              {loading ? <Spinner size={14} /> : <RefreshCw size={14} />}
            </IconButton>
            <IconButton label="Close" shortcut="Esc" onClick={close}>
              <X size={15} />
            </IconButton>
          </header>

          <div className="scope-toggle pull-tabs" role="tablist" aria-label="Pull request">
            <span className="scope-indicator" aria-hidden />
            {tabs.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                id={`pull-tab-${id}`}
                role="tab"
                aria-selected={tab === id}
                aria-controls={`pull-panel-${id}`}
                className={`scope-btn${tab === id ? " is-on" : ""}`}
                onClick={() => pick(id)}
              >
                {label}
              </button>
            ))}
          </div>

          {panel(
            "description",
            <>
              {details.error && (
                <div className="pull-note">
                  <span className="field-error" role="alert">
                    {details.error.message}
                  </span>
                  <button type="button" className="btn btn-sm" disabled={details.loading} onClick={() => void reload()}>
                    Retry
                  </button>
                </div>
              )}
              {pull ? (
                <DescriptionTab rootId={rootId} pull={pull} reload={reload} />
              ) : (
                !details.error && (
                  <div className="pull-note">
                    <Spinner size={18} />
                  </div>
                )
              )}
            </>,
          )}
          {panel(
            "messages",
            <MessagesTab
              rootId={rootId}
              number={number}
              url={url}
              branch={pull?.head}
              connected={pull?.canEdit ?? true}
              conversation={conversation}
              focus={focus}
              reload={reloadMessages}
            />,
          )}
          {panel("pipeline", <PipelineTab rootId={rootId} number={number} refreshSeq={refreshSeq} onReloaded={onPipelineRead} />)}
        </div>
      </div>

      {menu.anchor && pr && (
        <Menu anchor={menu.anchor} align="end" onClose={menu.close}>
          <MenuItem
            icon={<ExternalLink size={14} />}
            label="Open on GitHub"
            onSelect={() => {
              menu.close();
              void openLink(pr.url).catch(reportError);
            }}
          />
          {pr.state !== "merged" && (
            <>
              <MenuSeparator />
              <MenuItem
                icon={<PullRequestIcon state={isOpen ? "closed" : "open"} />}
                label={PULL_ACTIONS[isOpen ? "close" : "reopen"].label}
                danger={isOpen}
                disabled={busy !== null || !canEdit}
                onSelect={() => {
                  menu.close();
                  act(isOpen ? "close" : "reopen");
                }}
              />
            </>
          )}
        </Menu>
      )}
      {dialogs}
    </>
  );
}

function MessagesLabel({ count }: { count: MessageCount | null }) {
  if (!count || count.total === 0) return "Messages";
  const { total, unresolved } = count;
  return (
    <>
      Messages
      <span className={`tab-count${unresolved > 0 ? " is-unresolved" : ""}`} title={unresolved > 0 ? `${unresolved} unresolved` : undefined}>
        {total}
      </span>
    </>
  );
}

const CHECKS_LABEL: Record<ChecksState, string> = { failed: "Checks failed", running: "Checks running", passed: "Checks passed" };

function PipelineLabel({ checks }: { checks: ChecksState | null }) {
  return (
    <>
      Pipeline
      {checks && <span className={`tab-mark is-${checks}`} role="img" aria-label={CHECKS_LABEL[checks]} title={CHECKS_LABEL[checks]} />}
    </>
  );
}

/** Green once it can be merged; otherwise it is off and says why. */
function MergeButton({ pr, disabled, onMerge }: { pr: PullRequest; disabled: boolean; onMerge: () => void }) {
  const blocker = mergeBlocker(pr.merge);
  const tip = useTooltip(blocker ?? "");
  return (
    <>
      <button
        type="button"
        className={`btn btn-sm pull-merge${pr.merge?.state === "ready" ? " is-ready" : ""}`}
        disabled={disabled && !blocker}
        // A `disabled` button gets no pointer events, so it couldn't say why.
        aria-disabled={blocker ? true : undefined}
        onClick={() => !blocker && onMerge()}
        {...(blocker ? tip.handlers : {})}
      >
        Merge
      </button>
      {blocker && tip.tooltip}
    </>
  );
}
