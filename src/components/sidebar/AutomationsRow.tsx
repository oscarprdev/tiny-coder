import { Plus } from "lucide-react";
import { useShortcutLabel } from "../../store/shortcuts";
import { useUi } from "../../store/ui";
import { IconButton } from "../ui/IconButton";
import { useTooltip } from "../ui/Tooltip";

/** The way to the automations, over the projects: a section title like theirs that is also a button. */
export function AutomationsRow() {
  const selected = useUi((s) => s.mainView === "automations");
  const showAutomations = useUi((s) => s.showAutomations);
  const tip = useTooltip("Open automations", useShortcutLabel("openAutomations"));
  // The pointer's are on the title alone, so the button inside shows only its own tooltip.
  const { onFocus, onBlur, ...pointer } = tip.handlers;

  return (
    <div
      className={`sidebar-section-title automations-row hover-item${selected ? " is-selected" : ""}`}
      role="button"
      tabIndex={0}
      aria-current={selected ? "page" : undefined}
      onClick={showAutomations}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={(e) => {
        // Not the keys of the button inside.
        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        showAutomations();
      }}
    >
      <span className="automations-row-title" {...pointer}>
        Automations
      </span>
      {tip.tooltip}
      <IconButton
        label="New automation"
        size="sm"
        onClick={(e) => {
          e.stopPropagation();
          showAutomations();
          // Showing the view focuses it too; this is for one already on screen.
          document.querySelector<HTMLElement>(".automations .automation-prompt")?.focus();
        }}
      >
        <Plus size={14} />
      </IconButton>
    </div>
  );
}
