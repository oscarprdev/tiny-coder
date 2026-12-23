import { useEffect, useRef, useState } from "react";
import { errorField, formOf, inputOf, type AutomationForm as Form, type FormField } from "../../lib/automations";
import { effortName } from "../../lib/effort";
import { sameJson } from "../../lib/equal";
import { toAppError } from "../../lib/ipc";
import { effortFor } from "../../lib/models";
import { permissionName } from "../../lib/permission";
import { providerOf } from "../../lib/providers";
import { useAi } from "../../store/ai";
import { defaultForm, draftKey, useAutomations } from "../../store/automations";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { EffortItems, effortLevels } from "../chat/EffortPicker";
import { ModelList } from "../chat/ModelPicker";
import { PermissionItems, permissionFor, useFullAccessAsk } from "../chat/PermissionPicker";
import { Button } from "../ui/Button";
import { FadeScroll } from "../ui/FadeScroll";
import { MenuItem, MenuSeparator } from "../ui/Menu";
import { ProviderIcon } from "../ui/ProviderIcon";
import { Segmented } from "../ui/Segmented";
import { useFolderBranch } from "../sidebar/CheckoutTree";
import { NOTIFY, PaneHead } from "./parts";
import { ScheduleFields } from "./ScheduleFields";
import { SelectField } from "./SelectField";

/** A new automation, or the one of `id`. What is typed is kept until it is saved or cancelled. */
export function AutomationForm({ id }: { id: string | null }) {
  const key = draftKey(id);
  const automation = useAutomations((s) => s.list?.find((a) => a.id === id));
  const draft = useAutomations((s) => s.drafts[key]);
  const setDraft = useAutomations((s) => s.setDraft);
  const save = useAutomations((s) => s.save);
  const openDetail = useAutomations((s) => s.openDetail);
  const close = useAutomations((s) => s.close);
  const projects = useWorkspace((s) => s.projects);
  const worktrees = useWorkspace((s) => s.worktrees);
  const [initial] = useState(() => (automation ? formOf(automation) : defaultForm()));
  const base = automation ? formOf(automation) : initial;
  const form = draft ?? base;
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const update = (change: Partial<Form>) => {
    setFailure(null);
    setDraft(key, { ...form, ...change });
  };

  const { name, prompt, projectId, worktreeId } = form;
  const project = projects.find((p) => p.id === projectId);
  const missing = worktreeId !== null && !worktrees.some((w) => w.id === worktreeId && w.projectId === projectId);
  const complete = name.trim() !== "" && prompt.trim() !== "" && project !== undefined && !missing;
  const unchanged = id !== null && sameJson(form, base);
  const disabled = !complete || unchanged;

  const submit = async () => {
    if (disabled || saving || !projectId) return;
    setSaving(true);
    setFailure(null);
    try {
      await save(id, inputOf({ ...form, projectId }));
    } catch (e) {
      setFailure(toAppError(e).message);
    } finally {
      setSaving(false);
    }
  };

  const cancel = () => {
    setDraft(key, null);
    if (id) openDetail(id);
    else close();
  };

  const about = failure === null ? null : errorField(failure);
  const errorOf = (field: FormField) => (about === field ? failure : null);

  // The focus goes to what was refused: its field, else the message.
  useEffect(() => {
    if (failure === null) return;
    const field = about && formRef.current?.querySelector<HTMLElement>(`[data-field="${about}"] :is(input, textarea, button)`);
    (field || formRef.current?.querySelector<HTMLElement>(".form-error"))?.focus();
  }, [failure, about]);

  return (
    <form
      ref={formRef}
      className="pane-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <PaneHead title={id ? "Edit automation" : "New automation"} />
      <FadeScroll className="pane-scroll" padding={16} top={10}>
        <div className="form-group">
          <label className="field" data-field="name">
            Name
            <input
              // A new one starts here; an open draft comes back where the user clicks.
              autoFocus
              value={name}
              maxLength={60}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={about === "name" || undefined}
              onChange={(e) => update({ name: e.target.value })}
            />
            <FieldError message={errorOf("name")} />
          </label>
          <label className="field" data-field="prompt">
            Prompt
            <textarea
              rows={6}
              value={prompt}
              aria-invalid={about === "prompt" || undefined}
              onChange={(e) => update({ prompt: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !e.metaKey) return;
                e.preventDefault();
                void submit();
              }}
            />
            <FieldError message={errorOf("prompt")} />
          </label>
        </div>

        <ScheduleFields
          schedule={form.schedule}
          timezone={form.timezone}
          error={errorOf("schedule")}
          onSchedule={(schedule) => update({ schedule })}
          onTimezone={(timezone) => update({ timezone })}
        />

        <Where form={form} update={update} missing={missing} folderError={errorOf("folder")} threadError={errorOf("thread")} />
        <AgentFields form={form} update={update} error={errorOf("model")} />

        <fieldset className="form-group">
          <legend>Notify</legend>
          <Segmented label="Notify" options={NOTIFY} value={form.notify} onChange={(notify) => update({ notify })} />
        </fieldset>
      </FadeScroll>

      <footer className="pane-footer">
        {failure !== null && about === null && (
          <span className="field-error form-error" role="alert" tabIndex={-1}>
            {failure}
          </span>
        )}
        <button type="button" className="btn" onClick={cancel}>
          Cancel
        </button>
        <Button type="submit" className="btn btn-primary" busy={saving} disabled={disabled}>
          {id ? "Save" : "Create"}
        </Button>
      </footer>
    </form>
  );
}

function FieldError({ message }: { message: string | null }) {
  if (message === null) return null;
  return (
    <span className="field-error" role="alert">
      {message}
    </span>
  );
}

interface GroupProps {
  form: Form;
  update: (change: Partial<Form>) => void;
}

/** The folder it runs in and the thread the runs go to. */
function Where({ form, update, missing, folderError, threadError }: GroupProps & {
  missing: boolean;
  folderError: string | null;
  threadError: string | null;
}) {
  const { projectId, worktreeId, reuseThread, threadId } = form;
  const projects = useWorkspace((s) => s.projects);
  const worktrees = useWorkspace((s) => s.worktrees);
  const threads = useWorkspace((s) => s.threads);
  const project = projects.find((p) => p.id === projectId);
  const worktree = worktrees.find((w) => w.id === worktreeId);
  const here = threads
    .filter((t) => t.projectId === projectId && t.worktreeId === worktreeId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const thread = reuseThread ? here.find((t) => t.id === threadId) : undefined;

  return (
    <fieldset className="form-group">
      <legend>Where</legend>
      <div data-field="folder" className="form-group">
        <SelectField label="Project" value={project?.name ?? "Pick a project"} invalid={!project}>
          {(close) =>
            projects.map((p) => (
              <MenuItem
                key={p.id}
                label={p.name}
                checked={p.id === projectId}
                onSelect={() => {
                  close();
                  // Another folder has other threads.
                  if (p.id !== projectId) update({ projectId: p.id, worktreeId: null, threadId: null });
                }}
              />
            ))
          }
        </SelectField>
        {project && (
          <SelectField label="Folder" value={missing ? "Removed worktree" : (worktree?.name ?? "Project folder")} invalid={missing}>
            {(close) =>
              [null, ...worktrees.filter((w) => w.projectId === project.id)].map((w) => (
                <FolderItem
                  key={w?.id ?? project.id}
                  rootId={w?.id ?? project.id}
                  name={w?.name ?? "Project folder"}
                  checked={(w?.id ?? null) === worktreeId}
                  onSelect={() => {
                    close();
                    if ((w?.id ?? null) !== worktreeId) update({ worktreeId: w?.id ?? null, threadId: null });
                  }}
                />
              ))
            }
          </SelectField>
        )}
        <FieldError message={missing ? "That worktree was removed. Pick another folder." : folderError} />
      </div>
      <div data-field="thread" className="form-group">
        <SelectField label="Thread" value={thread?.title ?? (reuseThread ? "One thread for all runs" : "New thread each run")}>
          {(close) => {
            const pick = (change: Partial<Form>) => () => {
              close();
              update(change);
            };
            return (
              <>
                <MenuItem label="New thread each run" checked={!reuseThread} onSelect={pick({ reuseThread: false, threadId: null })} />
                <MenuItem
                  label="One thread for all runs"
                  checked={reuseThread && !thread}
                  onSelect={pick({ reuseThread: true, threadId: null })}
                />
                {here.length > 0 && <MenuSeparator />}
                <div className="menu-scroll">
                  {here.map((t) => (
                    <MenuItem
                      key={t.id}
                      label={t.title}
                      checked={thread?.id === t.id}
                      onSelect={pick({ reuseThread: true, threadId: t.id })}
                    />
                  ))}
                </div>
              </>
            );
          }}
        </SelectField>
        <FieldError message={threadError} />
      </div>
    </fieldset>
  );
}

/** A folder of the menu, with the branch it has checked out. */
function FolderItem({ rootId, name, checked, onSelect }: { rootId: string; name: string; checked: boolean; onSelect: () => void }) {
  const branch = useFolderBranch(rootId);
  return <MenuItem label={name} hint={branch ?? undefined} checked={checked} onSelect={onSelect} />;
}

/** The model, effort and permission of its turns. Picking here changes nothing of the chat's. */
function AgentFields({ form, update, error }: GroupProps & { error: string | null }) {
  const models = useAi((s) => s.models);
  const openSettings = useUi((s) => s.openSettings);
  const openQuickSheet = useUi((s) => s.openQuickSheet);
  const info = models.find((m) => m.id === form.model);
  const provider = providerOf(form.model);
  const permission = permissionFor(form.permission, provider);
  const effort = effortFor(form.effort, info);
  const full = useFullAccessAsk((id) => update({ permission: id }));

  return (
    <fieldset className="form-group" data-field="model">
      <legend>Agent</legend>
      <SelectField
        label="Model"
        width={268}
        value={
          <>
            <ProviderIcon provider={provider} size={13} />
            {info?.name ?? form.model}
          </>
        }
      >
        {(close) => (
          <ModelList
            current={form.model}
            onPick={(model) => {
              close();
              update({ model });
            }}
            onManage={(managed) => {
              close();
              openQuickSheet({ kind: "models", provider: managed });
            }}
            onConnect={() => {
              close();
              openSettings("providers");
            }}
          />
        )}
      </SelectField>
      {effortLevels(info).length > 0 && (
        <SelectField label="Effort" value={effortName(effort)} width={188}>
          {(close) => (
            <EffortItems
              model={info}
              current={effort}
              onPick={(picked) => {
                close();
                update({ effort: picked });
              }}
            />
          )}
        </SelectField>
      )}
      <SelectField label="Permission" value={permissionName(permission)} width={208}>
        {(close) => (
          <PermissionItems
            provider={provider}
            current={permission}
            onPick={(picked) => {
              close();
              full.pick(picked);
            }}
          />
        )}
      </SelectField>
      <p className="form-hint">Nobody is there to answer, so what the level denies fails.</p>
      <FieldError message={error} />
      {full.dialog}
    </fieldset>
  );
}
