// Registers the built-in templates as automations, in the project on screen. Each only once ever,
// which Rust keeps.
import { useEffect } from "react";
import { PROVIDER_IDS } from "../lib/providers";
import { localZone } from "../lib/schedule";
import { coalesced, eachOf, movedBookmarks, templateInput, unregistered } from "../lib/templateRegistration";
import { useAi } from "./ai";
import { useAutomationPrefs } from "./automationPrefs";
import { useAutomations } from "./automations";
import { modelFor } from "./models";
import { reportError } from "./toasts";
import { useUi } from "./ui";
import { useWorkspace } from "./workspace";

/** Whether every provider was looked at, so the model picked is one Create would pick. */
const allChecked = ({ models, providers }: ReturnType<typeof useAi.getState>) =>
  models.length > 0 && PROVIDER_IDS.every((id) => providers[id].status !== null);

const register = coalesced(async () => {
  const { loaded, activeProjectId: projectId } = useWorkspace.getState();
  const { list, registered, template: editing, registerTemplate } = useAutomations.getState();
  // A template's dialog goes with its card, so none is registered from under it.
  if (!loaded || projectId === null || list === null || registered === null || editing !== null) return;
  if (!allChecked(useAi.getState())) return;
  const { lastEffort: effort, lastPermission: permission } = useUi.getState();
  const defaults = { timezone: localZone(), projectId, model: modelFor(null), effort, permission };
  const removed = () => useAutomationPrefs.getState().removedTemplates;
  const failure = await eachOf(unregistered(registered, removed()), async (template) => {
    // It may have been removed since, or a dialog opened: closing that one registers the rest.
    if (removed().includes(template.id) || useAutomations.getState().template !== null) return;
    await registerTemplate(template.id, templateInput(template, defaults));
  });
  const moved = movedBookmarks(useAutomationPrefs.getState(), useAutomations.getState().list ?? []);
  if (moved) useAutomationPrefs.setState(moved);
  // One toast: what refuses one is likely to refuse the rest.
  if (failure) reportError(failure);
});

/** Registers once all it goes by is read, and again for another project, which retries what failed. */
export function useTemplateRegistration() {
  const loaded = useWorkspace((s) => s.loaded);
  const projectId = useWorkspace((s) => s.activeProjectId);
  const ready = useAutomations((s) => s.list !== null && s.registered !== null && s.template === null);
  const checked = useAi(allChecked);

  useEffect(() => {
    void register();
  }, [loaded, projectId, ready, checked]);
}
