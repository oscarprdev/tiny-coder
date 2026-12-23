import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { CalendarClock, Folder, FolderOpen, GitBranch, SlidersHorizontal } from "lucide-react";
import { onBranch, placesLabel, targetsOf, toggleTarget, withTargets, type AutomationForm, type Folder as Target } from "../../lib/automations";
import { permissionNote } from "../../lib/automationTemplates";
import { effortName } from "../../lib/effort";
import { effortFor } from "../../lib/models";
import { permissionName } from "../../lib/permission";
import { providerOf, PROVIDERS } from "../../lib/providers";
import { describeSchedule, toCron } from "../../lib/schedule";
import type { Automation, AutomationNotify } from "../../lib/types";
import { useFoldingBar } from "../../lib/useFoldingBar";
import { useGemLight } from "../../lib/useGemLight";
import { useAi } from "../../store/ai";
import { useAutomations } from "../../store/automations";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { EffortItems, effortLevels } from "../chat/EffortPicker";
import { ModelList } from "../chat/ModelPicker";
import { PermissionItems, permissionFor, useFullAccessAsk } from "../chat/PermissionPicker";
import { useFolderBranch } from "../sidebar/CheckoutTree";
import { MenuItem, MenuLabel, MenuSeparator } from "../ui/Menu";
import { ProviderIcon } from "../ui/ProviderIcon";
import { CategoryPicker } from "./CategoryPicker";
import { usePlace } from "./parts";
import { Picker } from "./Picker";
import { SCHEDULE_TALLEST, ScheduleFields } from "./ScheduleFields";
import { StatusBadge } from "./StatusBadge";
import type { FormProblem } from "./useAutomationForm";

const NOTIFY: { id: AutomationNotify; label: string }[] = [
  { id: "all", label: "Every run" },
  { id: "failures", label: "Failures" },
  { id: "none", label: "Never" },
];

interface FormProps {
  form: AutomationForm;
  update: (change: Partial<AutomationForm>) => void;
}

interface AutomationComposerProps extends FormProps {
  problem: FormProblem | null;
  /** Enter creates a new one, as in the chat. A saved one takes ⌘Enter. */
  isNew?: boolean;
  /** The one the form edits: its status is changed at once, apart from what is typed. */
  saved?: Automation;
  onSubmit: () => void;
  field?: RefObject<HTMLTextAreaElement | null>;
  autoFocus?: boolean;
  /** At the end of its bar. */
  children?: ReactNode;
}

/** An automation as a message: its prompt, and under it where, when, what for and how it runs. */
export function AutomationComposer({ form, update, problem, isNew = false, saved, onSubmit, field, autoFocus, children }: AutomationComposerProps) {
  const box = useRef<HTMLDivElement>(null);
  const own = useRef<HTMLTextAreaElement>(null);
  const text = field ?? own;
  const bar = useRef<HTMLDivElement>(null);
  useGemLight(box);
  useAutoHeight(text, form.prompt);
  useFoldingBar(bar);
  const provider = providerOf(form.model);
  const provided = permissionFor(form.permission, provider);
  const note = permissionNote(form.prompt, provided, provider);

  return (
    <div ref={box} className="composer gem-border is-stacked automation-composer">
      <textarea
        ref={text}
        className="automation-prompt"
        aria-label="Prompt"
        placeholder="What should run on its own?"
        autoFocus={autoFocus}
        value={form.prompt}
        aria-invalid={problem?.field === "prompt" || undefined}
        onChange={(e) => update({ prompt: e.target.value })}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          if (isNew ? e.shiftKey : !e.metaKey) return;
          e.preventDefault();
          onSubmit();
        }}
      />
      {problem && (
        <p className="field-error" role="alert">
          {problem.message}
        </p>
      )}
      {note && <p className="automation-note">{note}</p>}
      <div ref={bar} className="composer-bar">
        <div className="composer-meta automation-picks">
          <WherePicker form={form} update={update} invalid={problem?.field === "folder"} />
          <SchedulePicker form={form} update={update} invalid={problem?.field === "schedule"} />
          <CategoryPicker category={form.category} onPick={(category) => update({ category })} />
          <OptionsPicker form={form} update={update} invalid={problem?.field === "thread"} />
          {saved ? (
            <SavedStatus automation={saved} />
          ) : (
            <StatusBadge paused={form.paused} permission={provided} onChange={(paused) => update({ paused })} />
          )}
        </div>
        <div className="composer-meta">
          <AgentPickers form={form} update={update} invalid={problem?.field === "model"} />
          {children}
        </div>
      </div>
    </div>
  );
}

function SavedStatus({ automation }: { automation: Automation }) {
  const { id, paused, permission } = automation;
  const busy = useAutomations((s) => s.busy[id] === "status");
  const setPaused = useAutomations((s) => s.setPaused);
  return <StatusBadge paused={paused} permission={permission} busy={busy} onChange={(next) => void setPaused(id, next)} />;
}

/** Makes a textarea as tall as its text; its CSS says from where to where. */
function useAutoHeight(ref: RefObject<HTMLTextAreaElement | null>, value: string) {
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0";
    el.style.height = `${el.scrollHeight}px`;
  };
  useLayoutEffect(fit, [ref, value]);
  // The text wraps anew when the width changes, which its own height must not set off again.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    observer.observe(el);
    return () => observer.disconnect();
    // `fit` only reads the ref.
  }, [ref]);
}

type PickerProps = FormProps & { invalid: boolean };

function SchedulePicker({ form, update, invalid }: PickerProps) {
  return (
    <Picker
      label="Schedule"
      className="composer-effort model-trigger"
      width={320}
      invalid={invalid}
      form
      tallest={SCHEDULE_TALLEST}
      icon={<CalendarClock size={14} />}
      value={describeSchedule(toCron(form.schedule)) || "No schedule"}
    >
      {() => (
        <ScheduleFields
          schedule={form.schedule}
          timezone={form.timezone}
          onSchedule={(schedule) => update({ schedule })}
          onTimezone={(timezone) => update({ timezone })}
        />
      )}
    </Picker>
  );
}

/** The folders it runs in, one a project: a project's own, or, on main, one of its worktrees. */
function WherePicker({ form, update, invalid }: PickerProps) {
  const targets = targetsOf(form);
  const projects = useWorkspace((s) => s.projects);
  const worktrees = useWorkspace((s) => s.worktrees);
  const openProject = useWorkspace((s) => s.openProject);
  const place = usePlace();
  const { name, more, all } = placesLabel(targets.map(place));
  const has = ({ projectId, worktreeId }: Target) => targets.some((t) => t.projectId === projectId && t.worktreeId === worktreeId);
  const toggle = (folder: Target) => update(withTargets(toggleTarget(targets, folder)));

  const open = async () => {
    // Not to its threads: this one is for the automation.
    const project = await openProject({ show: false });
    if (!project) return;
    const folder = { projectId: project.id, worktreeId: null };
    if (!has(folder)) toggle(folder);
  };

  return (
    <Picker
      label="Folder"
      className="composer-effort model-trigger automation-where"
      width={260}
      invalid={invalid}
      icon={<Folder size={14} />}
      value={targets.length === 0 ? "No project" : name}
      more={more ? { count: more, all } : undefined}
    >
      {(close) => (
        <>
          <div className="menu-scroll">
            {projects.flatMap((project) =>
              [null, ...(form.branch === "new" ? [] : worktrees.filter((w) => w.projectId === project.id))].map((worktree) => (
                <FolderItem
                  key={worktree?.id ?? project.id}
                  rootId={worktree?.id ?? project.id}
                  name={worktree?.name ?? project.name}
                  isWorktree={worktree !== null}
                  checked={has({ projectId: project.id, worktreeId: worktree?.id ?? null })}
                  // It stays open: several can be picked.
                  onSelect={() => toggle({ projectId: project.id, worktreeId: worktree?.id ?? null })}
                />
              )),
            )}
          </div>
          {projects.length > 0 && <MenuSeparator />}
          <MenuItem
            icon={<FolderOpen size={14} />}
            label="Open project"
            onSelect={() => {
              close();
              void open();
            }}
          />
        </>
      )}
    </Picker>
  );
}

interface FolderItemProps {
  rootId: string;
  name: string;
  isWorktree: boolean;
  checked: boolean;
  onSelect: () => void;
}

/** A folder of the menu, with the branch it has checked out. A worktree sits under its project. */
function FolderItem({ rootId, name, isWorktree, checked, onSelect }: FolderItemProps) {
  const branch = useFolderBranch(rootId);
  const item = (
    <MenuItem
      icon={isWorktree ? <GitBranch size={14} /> : <Folder size={14} />}
      label={name}
      hint={branch && branch !== name ? <span className="folder-branch truncate">{branch}</span> : undefined}
      checked={checked}
      onSelect={onSelect}
    />
  );
  return isWorktree ? <div className="menu-nested">{item}</div> : item;
}

/** What is right for most and not worth a button each: the branch and thread its runs use, and what is told of them. */
function OptionsPicker({ form, update, invalid }: PickerProps) {
  const { branch, reuseThread, notify } = form;
  // What was kept for one way of using threads is not for the other.
  const noThreads = () => withTargets(targetsOf(form).map((t) => ({ ...t, threadId: null })));

  return (
    <Picker label="Options" className="icon-btn icon-btn-md" width={260} invalid={invalid} icon={<SlidersHorizontal size={14} />}>
      {(close) => {
        const pick = (change: Partial<AutomationForm>) => () => {
          close();
          update(change);
        };
        return (
          <>
            <MenuLabel>Branch</MenuLabel>
            <MenuItem label="Current branch" checked={branch === "current"} onSelect={pick(onBranch(form, "current"))} />
            <MenuItem label="New branch" checked={branch === "new"} onSelect={pick(onBranch(form, "new"))} />
            <MenuSeparator />
            <MenuLabel>Thread</MenuLabel>
            <MenuItem label="New thread each run" checked={!reuseThread} onSelect={pick({ reuseThread: false, ...noThreads() })} />
            <MenuItem
              label="One thread for all runs"
              checked={reuseThread}
              disabledReason={branch === "new" ? "Each new branch has its own thread" : undefined}
              onSelect={pick({ reuseThread: true, ...noThreads() })}
            />
            <MenuSeparator />
            <MenuLabel>Notify</MenuLabel>
            {NOTIFY.map((n) => (
              <MenuItem key={n.id} label={n.label} checked={n.id === notify} onSelect={pick({ notify: n.id })} />
            ))}
          </>
        );
      }}
    </Picker>
  );
}

/** The model, effort and permission of its turns. Picking here changes nothing of the chat's. */
function AgentPickers({ form, update, invalid }: PickerProps) {
  const info = useAi((s) => s.models.find((m) => m.id === form.model));
  const openSettings = useUi((s) => s.openSettings);
  const openQuickSheet = useUi((s) => s.openQuickSheet);
  const provider = providerOf(form.model);
  const permission = permissionFor(form.permission, provider);
  const effort = effortFor(form.effort, info);
  const full = useFullAccessAsk((id) => update({ permission: id }));

  return (
    <>
      <Picker
        label="Model"
        className="composer-model model-trigger"
        align="end"
        width={268}
        invalid={invalid}
        icon={<ProviderIcon provider={provider} size={13} />}
        value={info?.name ?? form.model}
        caret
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
      </Picker>
      {effortLevels(info).length > 0 && (
        <Picker label="Effort" className="composer-effort model-trigger" align="end" width={188} value={effortName(effort)}>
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
        </Picker>
      )}
      {PROVIDERS[provider].permissions.length > 0 && (
        <Picker label="Permission" className="composer-effort model-trigger" align="end" width={208} value={permissionName(permission)}>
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
        </Picker>
      )}
      {full.dialog}
    </>
  );
}
