import { useShortcutLabel } from "../../store/shortcuts";
import { useUi } from "../../store/ui";
import { useTooltip } from "../ui/Tooltip";

/** The way to the automations, over the projects: a section title like theirs that is also a button. */
export function AutomationsRow() {
  const selected = useUi((s) => s.mainView === "automations");
  const showAutomations = useUi((s) => s.showAutomations);
  const tip = useTooltip("Open automations", useShortcutLabel("openAutomations"));

  return (
    <div
      className={`sidebar-section-title automations-row hover-item${selected ? " is-selected" : ""}`}
      role="button"
      tabIndex={0}
      aria-current={selected ? "page" : undefined}
      onClick={showAutomations}
      {...tip.handlers}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        showAutomations();
      }}
    >
      <span className="automations-row-title">Automations</span>
      {tip.tooltip}
    </div>
  );
}
