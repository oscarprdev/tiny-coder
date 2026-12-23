import { Plus } from "lucide-react";
import { runningRun } from "../../lib/automations";
import { useAutomations } from "../../store/automations";
import { useUi } from "../../store/ui";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";

/** The way to the automations, over the projects: a section title like theirs that is also a button. */
export function AutomationsRow() {
  const selected = useUi((s) => s.mainView === "automations");
  const showAutomations = useUi((s) => s.showAutomations);
  const running = useAutomations((s) => s.list?.some((a) => runningRun(a) !== null) ?? false);

  return (
    <div
      className={`sidebar-section-title automations-row hover-item${selected ? " is-selected" : ""}`}
      role="button"
      tabIndex={0}
      aria-current={selected ? "page" : undefined}
      onClick={showAutomations}
      onKeyDown={(e) => {
        // Not the keys of the button inside.
        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        showAutomations();
      }}
    >
      <span>Automations</span>
      {running && (
        <span className="row-status" role="img" aria-label="An automation is running">
          <Spinner size={13} />
        </span>
      )}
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
