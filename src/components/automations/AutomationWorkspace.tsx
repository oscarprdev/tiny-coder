import { useRef } from "react";
import { ArrowUp } from "lucide-react";
import { templateFields, templatePermission } from "../../lib/automations";
import type { AutomationTemplate } from "../../lib/automationTemplates";
import { useUi } from "../../store/ui";
import { OverviewButtons, OverviewSlot } from "../chat/OverviewParts";
import type { ComposerFieldHandle } from "../chat/ComposerField";
import { useFullAccessAsk, useFullAccessGate } from "../chat/PermissionPicker";
import { HiddenSidebarButtons } from "../sidebar/HiddenSidebarButtons";
import { FadeScroll } from "../ui/FadeScroll";
import { Spinner } from "../ui/Spinner";
import { useTooltip } from "../ui/Tooltip";
import { AutomationComposer } from "./AutomationComposer";
import { AutomationGallery } from "./AutomationGallery";
import { AutomationsOverview } from "./AutomationTabs";
import { useAnnounceCreated } from "./useAnnounceCreated";
import { useAutomationForm, useNewForm } from "./useAutomationForm";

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

function NewAutomation() {
  const { form, update, submit, reset, problem, saving, changed, hasFolder, linksFullAccess } = useAutomationForm(null, useNewForm());
  const announce = useAnnounceCreated();
  const scroller = useRef<HTMLDivElement>(null);
  const field = useRef<ComposerFieldHandle>(null);
  const full = useFullAccessAsk((permission) => update({ permission }));
  const gate = useFullAccessGate();

  const missing = !form.prompt.trim() ? "Write a prompt" : form.projectId === null ? "Pick a project" : hasFolder ? null : "Pick another folder";
  const tip = useTooltip(missing ?? "Create automation", missing ? undefined : "↩");

  const create = () => {
    if (missing) return;
    // Its own Full access was asked for when it was picked.
    gate.ask(linksFullAccess ? "full" : "edit", async () => {
      const created = await submit();
      if (created) announce(created);
    });
  };

  const startOver = () => {
    // As if it was deleted by hand, so ⌘Z brings the text back.
    field.current?.replace("");
    reset();
  };

  const start = (template: AutomationTemplate) => {
    // As if it was typed, so ⌘Z brings back what was there.
    if (!field.current?.replace(template.prompt)) update({ prompt: template.prompt });
    update(templateFields(template));
    full.pick(templatePermission(template, form.model));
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
          onSubmit={create}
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
              onClick={create}
            >
              {saving ? <Spinner size={13} /> : <ArrowUp size={15} strokeWidth={2.5} />}
            </button>
          </span>
          {tip.tooltip}
        </AutomationComposer>
        <AutomationGallery onPick={start} />
      </div>
      {full.dialog}
      {gate.dialog}
    </FadeScroll>
  );
}
