import { useState } from "react";
import { MessageSquare, Pencil } from "lucide-react";
import { gitSetPullRequestField } from "../../lib/commands";
import { plainMarkdown } from "../../lib/githubMarkdown";
import type {
  AuthorRole,
  ChecksState,
  MergeMethod,
  MessageCount,
  PullAction,
  PullField as FieldName,
  PullRequestDetails,
  PullRequestOptions,
  ReviewState,
} from "../../lib/types";
import type { Remote } from "../../lib/useRemote";
import { useForge, useMe } from "../../store/forge";
import type { PullTab } from "../../store/pullDialog";
import { hasDraft, useDraft } from "../../store/pullDrafts";
import { reportError } from "../../store/toasts";
import { placeLabel } from "../../store/workspace";
import { Markdown } from "../chat/Markdown";
import { MarkdownEditor } from "../git/MarkdownEditor";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Loading, Skeleton, SkeletonText } from "../ui/Skeleton";
import { StatusMark, type Status } from "../ui/StatusMark";
import { MergeBox, MergeBoxSkeleton } from "./MergeBox";
import { LabelChip, peopleOptions, Person, PullField } from "./PullFields";
import type { BusyAction } from "./usePullActions";
import { usePullEdit } from "./usePullEdit";

/** What an author is to the repository, as a badge says it. */
export const ROLE: Record<AuthorRole, string> = {
  owner: "Owner",
  member: "Member",
  collaborator: "Collaborator",
  contributor: "Contributor",
};

const REVIEW: Record<ReviewState, Status> = {
  requested: { tone: "wait", label: "Waiting for review" },
  approved: { tone: "good", label: "Approved" },
  changesRequested: { tone: "bad", label: "Requested changes" },
  commented: { tone: "none", label: "Commented", icon: MessageSquare },
  dismissed: { tone: "none", label: "Review dismissed" },
};

interface DescriptionTabProps {
  rootId: string;
  pull: PullRequestDetails;
  options: Remote<PullRequestOptions>;
  checks: ChecksState | null;
  messages: MessageCount | null;
  busy: BusyAction | null;
  act: (action: PullAction) => void;
  merge: (method: MergeMethod) => Promise<void>;
  /** Commits of its branch that are only on this Mac. */
  unpushed: number;
  /** Reads the pull request again, here and in the overview. */
  reload: () => Promise<void>;
  onTab: (tab: PullTab) => void;
}

/** Whether a pull request can be merged, what it says and who is on it. */
export function DescriptionTab({ rootId, pull, options, checks, messages, busy, act, merge, unpushed, reload, onTab }: DescriptionTabProps) {
  const forge = useForge(rootId);

  return (
    <div className="pull-description">
      <div className="pull-main fade-list">
        <MergeBox
          forge={forge}
          pull={pull}
          checks={checks}
          messages={messages}
          busy={busy}
          act={act}
          merge={merge}
          unpushed={unpushed}
          onTab={onTab}
        />
        <Body rootId={rootId} pull={pull} reload={reload} />
      </div>
      <Side rootId={rootId} pull={pull} options={options} reload={reload} />
    </div>
  );
}

interface BodyProps {
  rootId: string;
  pull: PullRequestDetails;
  reload: () => Promise<void>;
}

/** The description, and the form to change it in the same place. */
function Body({ rootId, pull, reload }: BodyProps) {
  const draftKey = `edit:${rootId}:${pull.number}:body`;
  const [body, setBody] = useDraft(draftKey, pull.body);
  // A form closed halfway opens again where it was left.
  const [editing, setEditing] = useState(() => hasDraft(draftKey));
  const { busy, save } = usePullEdit(rootId, pull.number, reload);
  const isEditing = editing && pull.canEdit;

  const finish = () => {
    setBody(null);
    setEditing(false);
  };
  const submit = async () => {
    if (busy) return;
    if (body === pull.body || (await save({ body }))) finish();
  };

  return (
    <section className="pull-section" aria-label="Description">
      <header className="pull-field-head">
        <span>Description</span>
        {pull.canEdit && !isEditing && (
          <IconButton label="Edit description" size="sm" onClick={() => setEditing(true)}>
            <Pencil size={13} />
          </IconButton>
        )}
      </header>
      {isEditing ? (
        <div className="pull-card-form">
          <MarkdownEditor
            label="Description"
            value={body}
            rows={12}
            placeholder="What changed and why"
            disabled={busy}
            autoFocus
            onChange={setBody}
            onKeyDown={(e) => {
              if (e.key === "Enter" && e.metaKey && !e.nativeEvent.isComposing) void submit();
            }}
          />
          <div className="dialog-actions">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={finish}>
              Cancel
            </button>
            <Button className="btn btn-sm btn-primary" busy={busy} onClick={() => void submit()}>
              Save
              <kbd>⌘↩</kbd>
            </Button>
          </div>
        </div>
      ) : (
        <div className="pull-text">
          {pull.body.trim() ? <Markdown text={plainMarkdown(pull.body)} /> : <i className="text-3">No description</i>}
        </div>
      )}
    </section>
  );
}

/** The tab's boxes while the pull request is read. */
export function DescriptionSkeleton() {
  return (
    <div className="pull-description">
      <div className="pull-main fade-list">
        <MergeBoxSkeleton />
        <Loading label="Loading description" className="pull-section">
          <div className="pull-field-head">Description</div>
          <SkeletonText widths={["92%", "97%", "84%", "46%"]} />
        </Loading>
      </div>
      <Loading label="Loading details" className="pull-side fade-list">
        {["Reviewers", "Assignees", "Labels"].map((label) => (
          <div key={label} className="pull-field">
            <div className="pull-field-head">{label}</div>
            <div className="person">
              <Skeleton width={22} height={22} round />
              <Skeleton width={96} />
            </div>
          </div>
        ))}
      </Loading>
    </div>
  );
}

interface SideProps extends BodyProps {
  options: Remote<PullRequestOptions>;
}

/** Who and what is on the pull request. Each pick is sent at once and shows before the forge confirms it. */
function Side({ rootId, pull, options, reload }: SideProps) {
  const me = useMe(rootId);
  const forge = useForge(rootId);
  /** Changes on their way, by `field:name`. */
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const error = options.error?.message ?? null;

  const set = async (field: FieldName, name: string, on: boolean) => {
    const key = `${field}:${name}`;
    setPending((p) => ({ ...p, [key]: on }));
    try {
      await gitSetPullRequestField(rootId, pull.number, field, name, on);
    } catch (e) {
      reportError(e, `Update failed · ${placeLabel(rootId, forge.ref(pull.number))}`);
    }
    await reload();
    setPending((p) => {
      const { [key]: _done, ...rest } = p;
      return rest;
    });
  };

  /** The names a field has once what is on its way arrives. */
  const now = (field: FieldName, names: string[]) => {
    const start = `${field}:`;
    const added = Object.keys(pending)
      .filter((key) => key.startsWith(start) && pending[key])
      .map((key) => key.slice(start.length));
    return [...names.filter((n) => pending[start + n] !== false), ...added.filter((n) => !names.includes(n))];
  };

  const asked = now(
    "reviewer",
    pull.reviewers.filter((r) => !r.team && r.state === "requested").map((r) => r.name),
  );
  // Asking someone again takes the place of what they said before.
  const reviewed = pull.reviewers.filter((r) => (r.team || r.state !== "requested") && !asked.includes(r.name));
  const assignees = now("assignee", pull.assignees);
  const labels = now(
    "label",
    pull.labels.map((l) => l.name),
  );
  const colorOf = (name: string) => [...pull.labels, ...(options.data?.labels ?? [])].find((l) => l.name === name)?.color ?? "888888";
  const remove = (field: FieldName, name: string) => (pull.canEdit ? () => void set(field, name, false) : undefined);

  return (
    <aside className="pull-side fade-list" aria-label="Details">
      <PullField
        label="Reviewers"
        placeholder="Find a reviewer"
        options={peopleOptions(options.data?.people, me, [pull.author])}
        error={error}
        selected={asked}
        allowOther
        readOnly={!pull.canEdit}
        onToggle={(name, on) => void set("reviewer", name, on)}
        empty="No reviewers"
      >
        {[
          ...reviewed.map((r) => (
            <Person key={`${r.team}:${r.name}`} name={r.name} url={r.team ? null : forge.avatar(r.name)}>
              <StatusMark {...REVIEW[r.state]} size={15} />
            </Person>
          )),
          ...asked.map((name) => (
            <Person key={name} name={name} url={forge.avatar(name)} onRemove={remove("reviewer", name)}>
              <StatusMark {...REVIEW.requested} size={15} />
            </Person>
          )),
        ]}
      </PullField>
      <PullField
        label="Assignees"
        placeholder="Find someone to assign"
        options={peopleOptions(options.data?.people, me)}
        error={error}
        selected={assignees}
        allowOther
        readOnly={!pull.canEdit}
        onToggle={(name, on) => void set("assignee", name, on)}
        empty={
          me && pull.canEdit ? (
            <>
              No one ·{" "}
              <button type="button" className="text-btn" onClick={() => void set("assignee", me, true)}>
                Assign yourself
              </button>
            </>
          ) : (
            "No one"
          )
        }
      >
        {assignees.map((name) => (
          <Person key={name} name={name} url={forge.avatar(name)} onRemove={remove("assignee", name)} />
        ))}
      </PullField>
      <PullField
        label="Labels"
        placeholder="Find a label"
        options={options.data?.labels ?? null}
        error={error}
        selected={labels}
        readOnly={!pull.canEdit}
        onToggle={(name, on) => void set("label", name, on)}
        empty="No labels"
      >
        {labels.map((name) => (
          <LabelChip key={name} name={name} color={colorOf(name)} onRemove={remove("label", name)} />
        ))}
      </PullField>
    </aside>
  );
}
