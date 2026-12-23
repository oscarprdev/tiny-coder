import { useMemo, useRef } from "react";
import { ArrowUp } from "lucide-react";
import { newForm } from "../../lib/automations";
import { neededPermission, type AutomationTemplate } from "../../lib/automationTemplates";
import { isBelow } from "../../lib/permission";
import { providerOf } from "../../lib/providers";
import { formatWhen, fromCron, localZone } from "../../lib/schedule";
import { useModelFor } from "../../store/models";
import { useToasts } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { OverviewButtons, OverviewSlot } from "../chat/OverviewParts";
import { useFullAccessAsk } from "../chat/PermissionPicker";
import { HiddenSidebarButtons } from "../sidebar/HiddenSidebarButtons";
import { FadeScroll } from "../ui/FadeScroll";
import { Spinner } from "../ui/Spinner";
import { useTooltip } from "../ui/Tooltip";
import { AutomationComposer } from "./AutomationComposer";
import { AutomationGallery } from "./AutomationGallery";
import { AutomationsOverview } from "./AutomationTabs";
import { useAutomationForm } from "./useAutomationForm";

/** The main view of the automations, a peer of the chat: write one, or start from a template. */
export function AutomationWorkspace() {
  const panelOpen = useUi((s) => s.automationsPanelOpen);

  return (
    <main className="automations">
      <header className="chat-topbar" data-tauri-drag-region>
        <HiddenSidebarButtons />
        <div className="chat-title" data-tauri-drag-region>
          <span data-tauri-drag-region>Automations</span>
        </div>
        <div className="flex-1" data-tauri-drag-region />
        <OverviewButtons panelOpen={panelOpen} />
      </header>
      <div className="chat-body">
        <NewAutomation />
        <OverviewSlot>
          <AutomationsOverview />
        </OverviewSlot>
      </div>
    </main>
  );
}

/** A new automation's form: the folder on screen, and what a new thread would run with. */
function useNewForm() {
  const projectId = useWorkspace((s) => s.activeProjectId);
  const worktreeId = useWorkspace((s) => s.activeWorktreeId);
  const model = useModelFor(null);
  const effort = useUi((s) => s.lastEffort);
  const permission = useUi((s) => s.lastPermission);
  return useMemo(
    () => newForm({ timezone: localZone(), projectId, worktreeId, model, effort, permission }),
    [projectId, worktreeId, model, effort, permission],
  );
}

function NewAutomation() {
  const { form, update, submit, reset, problem, saving, changed, hasFolder } = useAutomationForm(null, useNewForm());
  const openPanel = useUi((s) => s.openAutomationsPanel);
  const showToast = useToasts((s) => s.show);
  const scroller = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const full = useFullAccessAsk((permission) => update({ permission }));

  const missing = !form.prompt.trim() ? "Write a prompt" : form.projectId === null ? "Pick a project" : hasFolder ? null : "Pick another folder";
  const tip = useTooltip(missing ?? "Create automation", missing ? undefined : "↩");

  const create = async () => {
    const created = await submit();
    if (!created) return;
    openPanel("upcoming");
    const next = created.nextRunAt;
    showToast("Automation created", next === null ? undefined : `Next run ${formatWhen(next, created.timezone)}`);
  };

  const startOver = () => {
    field.current?.focus();
    field.current?.select();
    // As if it was deleted by hand, so ⌘Z brings the text back.
    document.execCommand("delete");
    reset();
  };

  const start = (template: AutomationTemplate) => {
    const text = field.current;
    text?.focus({ preventScroll: true });
    text?.select();
    // As if it was typed, so ⌘Z brings back what was there.
    if (!document.execCommand("insertText", false, template.prompt)) update({ prompt: template.prompt });
    update({ name: template.name, icon: template.icon, schedule: fromCron(template.cron), category: template.category });
    const needed = neededPermission(template, providerOf(form.model));
    // Not Read only: that is Claude's plan mode, which is for plans rather than reports.
    full.pick(isBelow(needed, "edit") ? "edit" : needed);
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scroller.current?.scrollTo({ top: 0, behavior: calm ? "auto" : "smooth" });
  };

  return (
    <FadeScroll scroller={scroller} className="automations-scroll" padding={32} top={0}>
      <div className="automations-column">
        <header className="automations-head">
          <div>
            <h1>Create a new automation</h1>
            <p>A prompt that runs by itself, on a schedule.</p>
          </div>
          {changed && (
            <button type="button" className="btn" onClick={startOver}>
              Start fresh
            </button>
          )}
        </header>
        <AutomationComposer
          form={form}
          update={update}
          problem={problem}
          isNew
          onSubmit={() => void create()}
          field={field}
          autoFocus
        >
          {/* A disabled button swallows pointer events, so the tooltip hangs on a wrapper. */}
          <span className="automation-send" {...tip.handlers}>
            <button
              type="button"
              className="send-btn"
              aria-label={missing ?? "Create automation"}
              aria-busy={saving || undefined}
              disabled={missing !== null}
              onClick={() => void create()}
            >
              {saving ? <Spinner size={13} /> : <ArrowUp size={15} strokeWidth={2.5} />}
            </button>
          </span>
          {tip.tooltip}
        </AutomationComposer>
        <AutomationGallery onPick={start} />
      </div>
      {full.dialog}
    </FadeScroll>
  );
}
