import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { CalendarClock, ChevronDown, Folder, FolderOpen, GitBranch, SlidersHorizontal } from "lucide-react";
import type { AutomationForm } from "../../lib/automations";
import { permissionNote } from "../../lib/automationTemplates";
import { effortName } from "../../lib/effort";
import { effortFor } from "../../lib/models";
import { permissionName } from "../../lib/permission";
import { providerOf, PROVIDERS } from "../../lib/providers";
import { describeSchedule, toCron } from "../../lib/schedule";
import type { AutomationNotify } from "../../lib/types";
import { useGemLight } from "../../lib/useGemLight";
import { useAi } from "../../store/ai";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { EffortItems, effortLevels } from "../chat/EffortPicker";
import { ModelList } from "../chat/ModelPicker";
import { PermissionItems, permissionFor, useFullAccessAsk } from "../chat/PermissionPicker";
import { useFolderBranch } from "../sidebar/CheckoutTree";
import { MenuItem, MenuLabel, MenuSeparator } from "../ui/Menu";
import { ProviderIcon } from "../ui/ProviderIcon";
import { usePlace } from "./parts";
import { Picker } from "./Picker";
import { ScheduleFields } from "./ScheduleFields";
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
  /** Enter sends a new one, as in the chat; one being edited is saved with ⌘Enter. */
  submitOn: "enter" | "metaEnter";
  onSubmit: () => void;
  field?: RefObject<HTMLTextAreaElement | null>;
  autoFocus?: boolean;
  /** At the end of its bar. */
  children?: ReactNode;
}

/** An automation as a message: its prompt, and under it when, where and how it runs. */
export function AutomationComposer({ form, update, problem, submitOn, onSubmit, field, autoFocus, children }: AutomationComposerProps) {
  const box = useRef<HTMLDivElement>(null);
  const own = useRef<HTMLTextAreaElement>(null);
  const text = field ?? own;
  useGemLight(box);
  useAutoHeight(text, form.prompt);
  const provider = providerOf(form.model);
  const note = permissionNote(form.prompt, permissionFor(form.permission, provider), provider);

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
          if (submitOn === "enter" ? e.shiftKey : !e.metaKey) return;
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
      <div className="composer-bar">
        <div className="composer-meta automation-when">
          <SchedulePicker form={form} update={update} invalid={problem?.field === "schedule"} />
          <WherePicker form={form} update={update} invalid={problem?.field === "folder"} />
          <OptionsPicker form={form} update={update} invalid={problem?.field === "thread"} />
        </div>
        <div className="composer-meta">
          <AgentPickers form={form} update={update} invalid={problem?.field === "model"} />
          {children}
        </div>
      </div>
    </div>
  );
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
      value={
        <>
          <CalendarClock size={14} />
          <span className="truncate">{describeSchedule(toCron(form.schedule)) || "No schedule"}</span>
        </>
      }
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

/** The folder it runs in: a project's own, or one of its worktrees. */
function WherePicker({ form, update, invalid }: PickerProps) {
  const { projectId, worktreeId } = form;
  const projects = useWorkspace((s) => s.projects);
  const worktrees = useWorkspace((s) => s.worktrees);
  const openProject = useWorkspace((s) => s.openProject);
  const place = usePlace();
  const where = projectId === null ? "No project" : place({ projectId, worktreeId });

  const pick = (project: string, worktree: string | null) => {
    // Another folder has other threads.
    if (project !== projectId || worktree !== worktreeId) update({ projectId: project, worktreeId: worktree, threadId: null });
  };

  const open = async () => {
    // Not to its threads: this one is for the automation.
    const project = await openProject({ show: false });
    if (project) pick(project.id, null);
  };

  return (
    <Picker
      label="Folder"
      className="composer-effort model-trigger automation-where"
      width={260}
      tip={where}
      invalid={invalid}
      value={
        <>
          <Folder size={14} />
          <span className="truncate">{where}</span>
        </>
      }
    >
      {(close) => (
        <>
          <div className="menu-scroll">
            {projects.flatMap((project) =>
              [null, ...worktrees.filter((w) => w.projectId === project.id)].map((worktree) => (
                <FolderItem
                  key={worktree?.id ?? project.id}
                  rootId={worktree?.id ?? project.id}
                  name={worktree?.name ?? project.name}
                  isWorktree={worktree !== null}
                  checked={project.id === projectId && (worktree?.id ?? null) === worktreeId}
                  onSelect={() => {
                    close();
                    pick(project.id, worktree?.id ?? null);
                  }}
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

/** What is right for most and not worth a button each: the thread its runs go to, and what is told of them. */
function OptionsPicker({ form, update, invalid }: PickerProps) {
  const { projectId, worktreeId, reuseThread, threadId, notify } = form;
  const threads = useWorkspace((s) => s.threads);
  const here = threads
    .filter((t) => t.projectId === projectId && t.worktreeId === worktreeId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const thread = reuseThread ? here.find((t) => t.id === threadId) : undefined;

  return (
    <Picker label="Options" tip="Options" className="icon-btn icon-btn-md" width={260} invalid={invalid} value={<SlidersHorizontal size={15} />}>
      {(close) => {
        const pick = (change: Partial<AutomationForm>) => () => {
          close();
          update(change);
        };
        return (
          <>
            <MenuLabel>Thread</MenuLabel>
            <MenuItem label="New thread each run" checked={!reuseThread} onSelect={pick({ reuseThread: false, threadId: null })} />
            <MenuItem label="One thread for all runs" checked={reuseThread && !thread} onSelect={pick({ reuseThread: true, threadId: null })} />
            {here.length > 0 && (
              <div className="menu-scroll option-threads">
                {here.map((t) => (
                  <MenuItem key={t.id} label={t.title} checked={thread?.id === t.id} onSelect={pick({ reuseThread: true, threadId: t.id })} />
                ))}
              </div>
            )}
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
        value={
          <>
            <ProviderIcon provider={provider} size={13} />
            {info?.name ?? form.model}
            <ChevronDown size={12} className="text-3" />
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
            <>
              <PermissionItems
                provider={provider}
                current={permission}
                onPick={(picked) => {
                  close();
                  full.pick(picked);
                }}
              />
              <p className="menu-note">Nobody is there to answer, so what the level denies fails.</p>
            </>
          )}
        </Picker>
      )}
      {full.dialog}
    </>
  );
}
