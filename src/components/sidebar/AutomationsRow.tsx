import { useShortcutLabel } from "../../store/shortcuts";
import { useUi } from "../../store/ui";
import { SectionRow } from "./SectionRow";

/** The way to the automations, over the projects. */
export function AutomationsRow() {
  const selected = useUi((s) => s.mainView === "automations");
  const showAutomations = useUi((s) => s.showAutomations);
  const shortcut = useShortcutLabel("openAutomations");

  return (
    <SectionRow title="Automations" tip="Open automations" shortcut={shortcut} selected={selected} onSelect={showAutomations} />
  );
}
