import { Fragment, useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ExternalLink,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Pencil,
  RefreshCw,
  X,
} from "lucide-react";
import { openLink } from "../../lib/commands";
import type { ForgeWords } from "../../lib/forge";
import { timeAgo } from "../../lib/links";
import type { PullAction, PullRequest, PullRequestDetails, PullRequestOptions } from "../../lib/types";
import type { Remote } from "../../lib/useRemote";
import { useEscape } from "../../lib/useEscape";
import { useForge } from "../../store/forge";
import { hasDraft, useDraft } from "../../store/pullDrafts";
import { reportError } from "../../store/toasts";
import { CopyButton } from "../chat/CopyButton";
import { plural } from "../git/GitActionDialog";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { PullRequestIcon } from "../ui/PullRequestIcon";
import { Loading, Skeleton } from "../ui/Skeleton";
import { Spinner } from "../ui/Spinner";
import { StatusMark, type Status } from "../ui/StatusMark";
import { DiffStat } from "./DiffStat";
import { ROLE } from "./DescriptionTab";
import { BasePicker } from "./PullFields";
import { type BusyAction } from "./usePullActions";
import { usePullEdit } from "./usePullEdit";

interface PullHeaderProps {
  rootId: string;
  number: number;
  /** What the overview already knows, else what was read. */
  pr: PullRequest | undefined;
  /** Null until the pull request itself is read. */
  pull: PullRequestDetails | null;
  /** It couldn't be read, so nothing more is coming. */
  failed: boolean;
  options: Remote<PullRequestOptions>;
  /** Something the dialog shows is being read. */
  loading: boolean;
  busy: BusyAction | null;
  act: (action: PullAction) => void;
  reload: () => Promise<void>;
  onRefresh: () => void;
  onClose: () => void;
}

/** What every tab is about: its state and its title in one row, then who opened it and its branches. */
export function PullHeader(props: PullHeaderProps) {
  const { rootId, number, pr, pull, failed, options, loading, busy, act, reload, onRefresh, onClose } = props;
  const titleKey = `edit:${rootId}:${number}:title`;
  // A title left halfway opens again where it was.
  const [editing, setEditing] = useState(() => hasDraft(titleKey));
  const isEditing = editing && pull !== null && pull.canEdit;
  const pending = !pull && !failed;
  const forge = useForge(rootId);

  return (
    <header className="pull-head">
      <div className="pull-top">
        {pr ? (
          <StateButton forge={forge} state={pr.state} canEdit={pull?.canEdit ?? false} busy={busy} act={act} />
        ) : (
          pending && <Skeleton width={78} height={26} round />
        )}
        <div className="pull-heading">
          {isEditing ? (
            <TitleForm rootId={rootId} pull={pull} draftKey={titleKey} reload={reload} onDone={() => setEditing(false)} />
          ) : (
            <>
              {pr ? <h3 title={pr.title}>{pr.title}</h3> : failed ? <h3>{forge.title}</h3> : <Skeleton width={280} height={16} />}
              <span className="pull-number text-3">{forge.ref(number)}</span>
              {pull?.canEdit && (
                <IconButton label="Edit title" size="sm" onClick={() => setEditing(true)}>
                  <Pencil size={13} />
                </IconButton>
              )}
            </>
          )}
        </div>
        <IconButton label={forge.openLabel} disabled={!pr} onClick={() => pr && void openLink(pr.url).catch(reportError)}>
          <ExternalLink size={14} />
        </IconButton>
        <IconButton label="Refresh" disabled={loading} onClick={onRefresh}>
          {/* The first read shows as skeletons. */}
          {loading && pull ? <Spinner size={14} /> : <RefreshCw size={14} />}
        </IconButton>
        <IconButton label="Close" shortcut="Esc" onClick={onClose}>
          <X size={15} />
        </IconButton>
      </div>

      <div className="pull-meta">
        {pull && (
          <>
            <span className="pull-opened text-2">
              <Avatar name={pull.author} url={pull.authorAvatar} />
              <span className="truncate">
                <b title={pull.authorRole ? ROLE[pull.authorRole] : undefined}>{pull.author}</b> opened{" "}
                <time dateTime={pull.createdAt} title={new Date(pull.createdAt).toLocaleString()}>
                  {timeAgo(pull.createdAt)}
                </time>
              </span>
            </span>
            <Branches rootId={rootId} pull={pull} options={options} reload={reload} />
          </>
        )}
        {pending && (
          <Loading label={`Loading ${forge.noun}`} className="pull-meta-loading">
            <Skeleton width={22} height={22} round />
            <Skeleton width={150} />
            <Skeleton width={120} height={24} />
            <Skeleton width={70} height={24} />
          </Loading>
        )}
      </div>
    </header>
  );
}

interface TitleFormProps {
  rootId: string;
  pull: PullRequestDetails;
  draftKey: string;
  reload: () => Promise<void>;
  onDone: () => void;
}

function TitleForm({ rootId, pull, draftKey, reload, onDone }: TitleFormProps) {
  const [title, setTitle] = useDraft(draftKey, pull.title);
  const { busy, save } = usePullEdit(rootId, pull.number, reload);

  const finish = () => {
    setTitle(null);
    onDone();
  };
  const submit = async () => {
    const next = title.trim();
    if (busy || !next) return;
    if (next === pull.title || (await save({ title: next }))) finish();
  };
  useEscape(finish, !busy);

  return (
    <div className="pull-title-form">
      <input
        autoFocus
        type="text"
        aria-label="Title"
        value={title}
        disabled={busy}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit();
        }}
      />
      <button type="button" className="btn btn-sm" disabled={busy} onClick={finish}>
        Cancel
      </button>
      <Button className="btn btn-sm btn-primary" busy={busy} disabled={!title.trim()} onClick={() => void submit()}>
        Save
      </Button>
    </div>
  );
}

const STATE: Record<string, Status> = {
  open: { tone: "good", label: "Open", icon: GitPullRequest },
  draft: { tone: "none", label: "Draft", icon: GitPullRequestDraft },
  merged: { tone: "merged", label: "Merged" },
  closed: { tone: "bad", label: "Closed", icon: GitPullRequestClosed },
};
/** What a pull request can become from each state. */
const NEXT: Record<string, PullAction[]> = { open: ["draft", "close"], draft: ["ready", "close"], closed: ["reopen"] };
/** The icon of the state each action leads to. */
const LEADS_TO: Record<PullAction, string> = { ready: "open", draft: "draft", close: "closed", reopen: "open" };

interface StateButtonProps {
  forge: ForgeWords;
  state: string;
  canEdit: boolean;
  busy: BusyAction | null;
  act: (action: PullAction) => void;
}

/** The state as a badge, which opens what it can change to. */
function StateButton({ forge, state, canEdit, busy, act }: StateButtonProps) {
  const menu = useMenuAnchor();
  const actions = canEdit ? (NEXT[state] ?? []) : [];
  const { tone, label, icon } = STATE[state] ?? { tone: "none", label: state };
  const content = (
    <>
      <StatusMark tone={tone} icon={icon} running={busy !== null} size={18} />
      {label}
    </>
  );
  if (actions.length === 0) return <span className={`status-chip is-${tone}`}>{content}</span>;
  return (
    <>
      <button
        type="button"
        className={`status-chip is-${tone}`}
        aria-haspopup="menu"
        title="Change state"
        disabled={busy !== null}
        onClick={(e) => menu.openAt(e)}
      >
        {content}
        <ChevronDown size={13} />
      </button>
      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={menu.close}>
          {actions.map((action, i) => (
            <Fragment key={action}>
              {i > 0 && <MenuSeparator />}
              <MenuItem
                icon={<PullRequestIcon state={LEADS_TO[action]} />}
                label={forge.actions[action].label}
                danger={action === "close"}
                onSelect={() => {
                  menu.close();
                  act(action);
                }}
              />
            </Fragment>
          ))}
        </Menu>
      )}
    </>
  );
}

interface BranchesProps {
  rootId: string;
  pull: PullRequestDetails;
  options: Remote<PullRequestOptions>;
  reload: () => Promise<void>;
}

/** The branch it comes from and the one it merges into, which an open one can change. */
function Branches({ rootId, pull, options, reload }: BranchesProps) {
  const [next, setNext] = useState<string | null>(null);
  const { busy, save } = usePullEdit(rootId, pull.number, reload);
  const isOpen = pull.state === "open" || pull.state === "draft";
  const forge = useForge(rootId);

  return (
    <span className="pull-branches">
      <span className="pull-branch" title={pull.head}>
        <span className="truncate">{pull.head}</span>
        <CopyButton text={pull.head} label="Copy branch name" />
      </span>
      <ArrowRight size={13} aria-label="into" />
      {isOpen && pull.canEdit ? (
        <BasePicker
          value={pull.base}
          branches={options.data?.branches.filter((b) => b !== pull.head) ?? null}
          error={options.error?.message ?? null}
          disabled={busy}
          onPick={(base) => base !== pull.base && setNext(base)}
        />
      ) : (
        <span className="pull-branch" title={pull.base}>
          <span className="truncate">{pull.base}</span>
        </span>
      )}
      {next && (
        <ConfirmDialog
          title="Change base branch?"
          body={`${forge.ref(pull.number)} will merge into ${next} instead of ${pull.base}. Its changes are compared with the new base.`}
          confirmLabel="Change base"
          busy={busy}
          onConfirm={() => void save({ base: next }).then(() => setNext(null))}
          onClose={() => setNext(null)}
        />
      )}
    </span>
  );
}

/** How much it changes, at the end of the tabs' row. */
export function PullSize({ pull }: { pull: PullRequestDetails }) {
  const { files, commits, additions, deletions } = pull;
  return (
    <span className="pull-size" title={`${plural(commits, "commit")}, ${plural(files, "changed file")}`}>
      <span className="text-2">{plural(files, "file")}</span>
      <DiffStat additions={additions} deletions={deletions} />
    </span>
  );
}
