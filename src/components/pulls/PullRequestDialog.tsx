import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { gitConversation, gitPipelines, gitPullRequestDetails } from "../../lib/commands";
import type { Conversation, MessageCount } from "../../lib/types";
import { useEscape } from "../../lib/useEscape";
import { useLeave } from "../../lib/useLeave";
import { useRemote } from "../../lib/useRemote";
import { useWhileChecking } from "../../lib/useWhileChecking";
import { useForge } from "../../store/forge";
import { usePullDialog, type PullTab } from "../../store/pullDialog";
import { usePulls } from "../../store/pulls";
import { Button } from "../ui/Button";
import { FadeScroll } from "../ui/FadeScroll";
import { Skeleton } from "../ui/Skeleton";
import { CommitsTab } from "./CommitsTab";
import { DescriptionSkeleton, DescriptionTab } from "./DescriptionTab";
import { MessagesTab } from "./MessagesTab";
import { PipelinesTab } from "./PipelinesTab";
import { usePullOptions } from "./PullFields";
import { PullHeader, PullSize } from "./PullHeader";
import { usePullActions } from "./usePullActions";

/** Everything about one pull request: its description, its messages, its commits and its pipelines. */
export function PullRequestDialog() {
  const open = usePullDialog((s) => s.open);
  if (!open) return null;
  return <Dialog key={`${open.rootId}:${open.number}`} rootId={open.rootId} number={open.number} tab={open.tab} focus={open.focus} />;
}

/** The same numbers the overview shows, from the messages themselves. */
function countMessages({ items }: Conversation): MessageCount {
  return {
    total: items.reduce((n, item) => n + item.messages.length, 0),
    unresolved: items.filter((item) => item.resolvable && !item.resolved).length,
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
  const forge = useForge(rootId);
  // Shows at once while the pull request itself is read.
  const listed = usePulls((s) => s.byRoot[rootId]?.items.find((pr) => pr.number === number));
  const readDetails = useCallback(() => gitPullRequestDetails(rootId, number), [rootId, number]);
  const readMessages = useCallback(() => gitConversation(rootId, number), [rootId, number]);
  const readRuns = useCallback(() => gitPipelines(rootId, number), [rootId, number]);
  const details = useRemote(readDetails);
  const conversation = useRemote(readMessages);
  const runs = useRemote(readRuns);
  const options = usePullOptions(rootId);
  /** Tabs opened so far: they stay mounted, so going back finds them as they were. */
  const [visited, setVisited] = useState<PullTab[]>([tab]);
  /** Bumped by Refresh, for the commits, which read themselves. */
  const [refreshSeq, setRefreshSeq] = useState(0);
  const overlay = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);

  const pull = details.data;
  const known = pull ?? listed;
  const messages = conversation.data ? countMessages(conversation.data) : (listed?.messages ?? null);
  const pr = known && { ...known, messages };

  const { reload: reloadDetails } = details;
  const { reload: reloadConversation } = conversation;
  const { reload: reloadRuns } = runs;
  const reload = useCallback(async () => {
    await Promise.all([reloadDetails(), reloadList(rootId)]);
  }, [reloadDetails, reloadList, rootId]);
  const reloadMessages = useCallback(async () => {
    // What can be merged depends on them too, when the repository asks for resolved threads.
    await Promise.all([reloadConversation(), reload()]);
  }, [reloadConversation, reload]);
  const onPipelineChanged = useCallback(async () => {
    await Promise.all([reloadRuns(), reload()]);
  }, [reloadRuns, reload]);

  const { busy, act, merge, unpushed, dialogs } = usePullActions(rootId, pr, reload);
  useWhileChecking(pull?.merge?.state === "checking", pull, reload);
  useLeave(overlay);
  useEscape(close);
  useEffect(() => dialog.current?.focus(), []);

  const pick = (next: PullTab) => {
    setVisited((tabs) => (tabs.includes(next) ? tabs : [...tabs, next]));
    setTab(next);
  };

  const refresh = () => {
    void reloadMessages();
    void reloadRuns();
    setRefreshSeq((n) => n + 1);
  };

  const loading = details.loading || conversation.loading || runs.loading;

  const checks = (listed ?? pull)?.checks ?? null;

  const tabs: { id: PullTab; label: ReactNode }[] = [
    { id: "description", label: "Description" },
    { id: "messages", label: <MessagesLabel count={messages} /> },
    { id: "commits", label: <CountLabel name="Commits" count={pull?.commits ?? 0} /> },
    { id: "pipeline", label: <CountLabel name="Pipelines" count={runs.data?.length ?? 0} /> },
  ];

  const panel = (id: PullTab, content: ReactNode) =>
    visited.includes(id) && (
      <FadeScroll
        key={id}
        padding={20}
        top={4}
        id={`pull-panel-${id}`}
        className={`pull-body is-${id}`}
        role="tabpanel"
        aria-labelledby={`pull-tab-${id}`}
        hidden={tab !== id}
      >
        {content}
      </FadeScroll>
    );

  return (
    <>
      <div ref={overlay} className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
        <div
          ref={dialog}
          className="dialog pull-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={`${forge.title} ${forge.ref(number)}`}
          tabIndex={-1}
        >
          <PullHeader
            rootId={rootId}
            number={number}
            pr={pr ?? undefined}
            pull={pull}
            failed={details.error !== null}
            options={options}
            loading={loading}
            busy={busy}
            act={act}
            reload={reload}
            onRefresh={refresh}
            onClose={close}
          />

          <div className="pull-bar">
            <div className="scope-toggle pull-tabs" role="tablist" aria-label={forge.title}>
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
            {pull ? <PullSize pull={pull} /> : !details.error && <Skeleton width={150} />}
          </div>

          {panel(
            "description",
            <>
              {details.error && (
                <div className="pull-note">
                  <span className="field-error" role="alert">
                    {details.error.message}
                  </span>
                  <Button className="btn btn-sm" busy={details.loading} onClick={() => void reload()}>
                    Retry
                  </Button>
                </div>
              )}
              {pull ? (
                <DescriptionTab
                  rootId={rootId}
                  pull={pull}
                  options={options}
                  checks={checks}
                  messages={messages}
                  busy={busy}
                  act={act}
                  merge={merge}
                  unpushed={unpushed}
                  reload={reload}
                  onTab={pick}
                />
              ) : (
                !details.error && <DescriptionSkeleton />
              )}
            </>,
          )}
          {panel(
            "messages",
            <MessagesTab
              rootId={rootId}
              number={number}
              url={pr?.url}
              branch={pull?.head}
              connected={pull?.canEdit ?? true}
              conversation={conversation}
              focus={focus}
              reload={reloadMessages}
            />,
          )}
          {panel("commits", <CommitsTab rootId={rootId} number={number} total={pull?.commits ?? null} refreshSeq={refreshSeq} />)}
          {panel("pipeline", <PipelinesTab rootId={rootId} number={number} connected={pull?.canEdit ?? true} runs={runs} onChanged={onPipelineChanged} />)}
        </div>
      </div>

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

function CountLabel({ name, count }: { name: string; count: number }) {
  return (
    <>
      {name}
      {count > 0 && <span className="tab-count">{count}</span>}
    </>
  );
}
