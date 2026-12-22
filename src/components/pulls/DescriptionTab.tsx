import { useState, type KeyboardEvent } from "react";
import { ArrowRight, CircleAlert, CircleCheck, CircleSlash, Clock, GitBranch, MessageSquare, Pencil } from "lucide-react";
import { gitEditPullRequest, gitSetPullRequestField } from "../../lib/commands";
import { plainMarkdown } from "../../lib/githubMarkdown";
import { timeAgo } from "../../lib/links";
import type { PullEdit, PullField as FieldName, PullRequestDetails, ReviewState } from "../../lib/types";
import { useProfile } from "../../store/profile";
import { hasDraft, useDraft } from "../../store/pullDrafts";
import { reportError, useToasts } from "../../store/toasts";
import { placeLabel } from "../../store/workspace";
import { Markdown } from "../chat/Markdown";
import { plural } from "../git/GitActionDialog";
import { MarkdownEditor } from "../git/MarkdownEditor";
import { BasePicker, LabelChip, peopleOptions, Person, PullField, usePullOptions } from "./PullFields";

const REVIEW: Record<ReviewState, { label: string; icon: typeof Clock }> = {
  requested: { label: "Waiting for review", icon: Clock },
  approved: { label: "Approved", icon: CircleCheck },
  changesRequested: { label: "Requested changes", icon: CircleAlert },
  commented: { label: "Commented", icon: MessageSquare },
  dismissed: { label: "Review dismissed", icon: CircleSlash },
};

function ReviewMark({ state }: { state: ReviewState }) {
  const { label, icon: Icon } = REVIEW[state];
  return (
    <span className={`review-mark is-${state}`} role="img" aria-label={label} title={label}>
      <Icon size={13} />
    </span>
  );
}

interface DescriptionTabProps {
  rootId: string;
  pull: PullRequestDetails;
  /** Reads the pull request again, here and in the overview. */
  reload: () => Promise<void>;
}

/** What a pull request says and who is on it, and the form to change its title, text and base. */
export function DescriptionTab({ rootId, pull, reload }: DescriptionTabProps) {
  const key = `edit:${rootId}:${pull.number}`;
  // A form closed halfway opens again where it was left.
  const [editing, setEditing] = useState(() => hasDraft(`${key}:title`, `${key}:body`, `${key}:base`));
  const options = usePullOptions(rootId);
  const optionsError = options.error?.message ?? null;

  return (
    <div className="pull-description">
      <div className="pull-main">
        {editing && pull.canEdit ? (
          <EditForm
            rootId={rootId}
            pull={pull}
            draftKey={key}
            branches={options.data?.branches ?? null}
            branchesError={optionsError}
            reload={reload}
            onDone={() => setEditing(false)}
          />
        ) : (
          <>
            <div className="pull-byline text-2">
              <span className="truncate">
                {pull.author} opened it{" "}
                <time dateTime={pull.createdAt} title={new Date(pull.createdAt).toLocaleString()}>
                  {timeAgo(pull.createdAt)}
                </time>
              </span>
              {pull.canEdit && (
                <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>
                  <Pencil size={12} />
                  Edit
                </button>
              )}
            </div>
            <div className="pull-text">
              {pull.body.trim() ? <Markdown text={plainMarkdown(pull.body)} /> : <span className="text-3">No description</span>}
            </div>
          </>
        )}
      </div>
      <Side rootId={rootId} pull={pull} options={options} reload={reload} />
    </div>
  );
}

interface EditFormProps {
  rootId: string;
  pull: PullRequestDetails;
  draftKey: string;
  branches: string[] | null;
  branchesError: string | null;
  reload: () => Promise<void>;
  onDone: () => void;
}

function EditForm({ rootId, pull, draftKey, branches, branchesError, reload, onDone }: EditFormProps) {
  const [title, setTitle] = useDraft(`${draftKey}:title`, pull.title);
  const [body, setBody] = useDraft(`${draftKey}:body`, pull.body);
  const [base, setBase] = useDraft(`${draftKey}:base`, pull.base);
  const [busy, setBusy] = useState(false);
  const isOpen = pull.state === "open" || pull.state === "draft";

  const finish = () => {
    setTitle(null);
    setBody(null);
    setBase(null);
    onDone();
  };

  const save = async () => {
    if (busy || !title.trim()) return;
    // Only what changed: the rest may have been edited on GitHub meanwhile.
    const edit: PullEdit = {};
    if (title.trim() !== pull.title) edit.title = title.trim();
    if (body !== pull.body) edit.body = body;
    if (base !== pull.base) edit.base = base;
    if (Object.keys(edit).length === 0) return finish();
    setBusy(true);
    const where = placeLabel(rootId, `#${pull.number}`);
    try {
      await gitEditPullRequest(rootId, pull.number, edit);
      useToasts.getState().show("Updated pull request", where);
      await reload();
      finish();
    } catch (e) {
      reportError(e, `Update failed · ${where}`);
    }
    setBusy(false);
  };

  const onEnter = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) void save();
  };

  return (
    <div className="pull-form">
      <label className="field">
        Title
        <input autoFocus type="text" value={title} disabled={busy} onChange={(e) => setTitle(e.target.value)} onKeyDown={onEnter} />
      </label>
      {/* Not a label: a click on it would press the first toolbar button. */}
      <div className="field">
        Description
        <MarkdownEditor
          label="Description"
          value={body}
          rows={14}
          placeholder="What changed and why"
          disabled={busy}
          onChange={setBody}
          onKeyDown={(e) => e.metaKey && onEnter(e)}
        />
      </div>
      {isOpen && (
        <div className="pull-form-base text-2">
          Merges into
          <BasePicker value={base} branches={branches} error={branchesError} disabled={busy} onPick={setBase} />
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn" disabled={busy} onClick={finish}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={busy || !title.trim()} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}

interface SideProps extends DescriptionTabProps {
  options: ReturnType<typeof usePullOptions>;
}

/** Who and what is on the pull request. Each pick is sent at once and shows before GitHub confirms it. */
function Side({ rootId, pull, options, reload }: SideProps) {
  const me = useProfile((s) => s.profile?.githubLogin ?? null);
  /** Changes on their way, by `field:name`. */
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const error = options.error?.message ?? null;

  const set = async (field: FieldName, name: string, on: boolean) => {
    const key = `${field}:${name}`;
    setPending((p) => ({ ...p, [key]: on }));
    try {
      await gitSetPullRequestField(rootId, pull.number, field, name, on);
    } catch (e) {
      reportError(e, `Update failed · ${placeLabel(rootId, `#${pull.number}`)}`);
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
    <aside className="pull-side" aria-label="Details">
      <PullField
        label="Reviewers"
        placeholder="Find a reviewer"
        options={peopleOptions(options.data?.people, me, [pull.author])}
        error={error}
        selected={asked}
        allowOther
        readOnly={!pull.canEdit}
        onToggle={(name, on) => void set("reviewer", name, on)}
      >
        {[
          ...reviewed.map((r) => (
            <Person key={`${r.team}:${r.name}`} name={r.name}>
              <ReviewMark state={r.state} />
            </Person>
          )),
          ...asked.map((name) => (
            <Person key={name} name={name} onRemove={remove("reviewer", name)}>
              <ReviewMark state="requested" />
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
      >
        {assignees.map((name) => (
          <Person key={name} name={name} onRemove={remove("assignee", name)} />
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
      >
        {labels.map((name) => (
          <LabelChip key={name} name={name} color={colorOf(name)} onRemove={remove("label", name)} />
        ))}
      </PullField>
      <section className="pull-field" aria-label="Changes">
        <header className="pull-field-head">Changes</header>
        <div className="pull-branches" title={`${pull.head} into ${pull.base}`}>
          <GitBranch size={13} />
          <span className="truncate">{pull.head}</span>
          <ArrowRight size={12} />
          <span className="truncate">{pull.base}</span>
        </div>
        <div className="text-2">
          {plural(pull.commits, "commit")} · {plural(pull.files, "file")}
        </div>
        <span className="stat">
          <span className="add">+{pull.additions}</span>
          <span className="del">−{pull.deletions}</span>
        </span>
      </section>
    </aside>
  );
}
