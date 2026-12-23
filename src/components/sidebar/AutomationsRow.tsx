import { CalendarClock, Plus } from "lucide-react";
import { runningRun } from "../../lib/automations";
import { useAutomations } from "../../store/automations";
import { useUi } from "../../store/ui";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";

/** The way to the automations, over the projects. */
export function AutomationsRow() {
  const selected = useUi((s) => s.mainView === "automations");
  const showAutomations = useUi((s) => s.showAutomations);
  const openForm = useAutomations((s) => s.openForm);
  const running = useAutomations((s) => s.list?.some((a) => runningRun(a) !== null) ?? false);

  return (
    <div
      className={`sidebar-row hover-item automations-row${selected ? " is-selected" : ""}`}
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
      <CalendarClock size={16} className="row-icon" />
      <span className="row-label">Automations</span>
      {running && (
        <span className="row-status" role="img" aria-label="An automation is running">
          <Spinner size={13} />
        </span>
      )}
      <div className="row-actions">
        <IconButton
          label="New automation"
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            showAutomations();
            openForm(null);
          }}
        >
          <Plus size={14} />
        </IconButton>
      </div>
    </div>
  );
}
