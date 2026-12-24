import { useState } from "react";
import { X } from "lucide-react";
import { templateForm } from "../../lib/automations";
import type { AutomationTemplate } from "../../lib/automationTemplates";
import { useAutomations } from "../../store/automations";
import { useUi } from "../../store/ui";
import { Button } from "../ui/Button";
import { useFullAccessGate } from "../chat/PermissionPicker";
import { FadeScroll } from "../ui/FadeScroll";
import { IconButton } from "../ui/IconButton";
import { Sheet } from "../ui/Sheet";
import { AutomationComposer } from "./AutomationComposer";
import { useAnnounceCreated } from "./useAnnounceCreated";
import { useAutomationForm, useNewForm } from "./useAutomationForm";

/** A template opened to edit it, then create the automation. */
export function TemplateDialog({ template, onClose }: { template: AutomationTemplate; onClose: () => void }) {
  return (
    <Sheet label={template.name} first onClose={onClose}>
      {(fade) => <Content template={template} close={fade} />}
    </Sheet>
  );
}

function Content({ template, close }: { template: AutomationTemplate; close: () => void }) {
  const blank = useNewForm();
  // As it was on opening: allowing Full access from the picker is the picker's to apply.
  const [fullAllowed] = useState(() => useUi.getState().fullAccessAck);
  const { form, update, submit, reset, problem, saving, hasFolder, linksFullAccess } = useAutomationForm(
    null,
    templateForm(blank, template, fullAllowed),
    `template:${template.id}`,
  );
  const announce = useAnnounceCreated();
  const closeNow = useAutomations((s) => s.close);
  const gate = useFullAccessGate();

  const complete = form.prompt.trim() !== "" && hasFolder;
  const save = async () => {
    const created = await submit();
    if (!created) return;
    // A draft takes the gallery to All, and this dialog's card with it, so it can't wait for the fade.
    if (created.paused) closeNow();
    else close();
    announce(created);
  };
  // Its own Full access was asked for when it was picked.
  const create = () => complete && gate.ask(linksFullAccess ? "full" : "edit", () => void save());

  return (
    <>
      <header className="automation-dialog-head">
        <input
          className="automation-name-field"
          aria-label="Name"
          value={form.name}
          maxLength={60}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={problem?.field === "name" || undefined}
          placeholder="Name"
          onChange={(e) => update({ name: e.target.value })}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            create();
          }}
        />
        <IconButton label="Close" shortcut="Esc" onClick={close}>
          <X size={15} />
        </IconButton>
      </header>
      <FadeScroll className="automation-dialog-body" padding={20} top={0}>
        <div className="automation-edit">
          <AutomationComposer form={form} update={update} problem={problem} onSubmit={create} />
          <footer className="automation-edit-actions">
            <button
              type="button"
              className="btn"
              onClick={() => {
                reset();
                close();
              }}
            >
              Cancel
            </button>
            <Button className="btn btn-primary" busy={saving} disabled={!complete} onClick={create}>
              Create
            </Button>
          </footer>
        </div>
      </FadeScroll>
      {gate.dialog}
    </>
  );
}
