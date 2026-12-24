import { automationState, executionsOf, goingRuns, shownAutomations, type AutomationFilter } from "../../lib/automations";
import { useAutomations } from "../../store/automations";
import { SearchField } from "../ui/SearchField";
import { Segmented } from "../ui/Segmented";
import { AutomationRow } from "./AutomationRow";
import { AutomationRows } from "./AutomationRows";
import { STATES, useMinute, usePlace, useScheduledRow } from "./parts";

const FILTERS: { id: AutomationFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "running", label: "Running" },
  { id: "failed", label: "Failed" },
];

/** The running and failed automations, with their search and filter. */
export function AutomationList() {
  const list = useAutomations((s) => s.list);
  const query = useAutomations((s) => s.query);
  const setQuery = useAutomations((s) => s.setQuery);
  const filter = useAutomations((s) => s.filter);
  const setFilter = useAutomations((s) => s.setFilter);
  const place = usePlace();
  const row = useScheduledRow(useMinute());
  const executions = executionsOf(list ?? []);
  const shown = shownAutomations(executionsOf(list ?? [], filter), query, place);

  return (
    <AutomationRows
      toolbar={
        executions.length > 0 && (
          <>
            <SearchField
              label="Search automations"
              placeholder="Search"
              value={query}
              onChange={setQuery}
              onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            />
            <Segmented label="Show" options={FILTERS} value={filter} onChange={setFilter} />
          </>
        )
      }
      empty={
        executions.length === 0 ? (
          <div className="panel-empty">
            <p>Nothing running or failed</p>
          </div>
        ) : (
          <div className="panel-empty">
            <p>No automations match</p>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setQuery("");
                setFilter("all");
              }}
            >
              Clear
            </button>
          </div>
        )
      }
    >
      {shown.map((automation) => (
        <AutomationRow
          key={automation.id}
          automation={automation}
          mark={STATES[automationState(automation, goingRuns(automation, list ?? []))]}
          {...row(automation)}
        />
      ))}
    </AutomationRows>
  );
}
