import type { ReactNode } from "react";
import { CalendarClock } from "lucide-react";
import { automationState, executionsOf, runningRun, shownAutomations, targetsOf, type AutomationFilter } from "../../lib/automations";
import { describeSchedule } from "../../lib/schedule";
import type { Automation } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { FadeScroll } from "../ui/FadeScroll";
import { BookmarkMark } from "../ui/MoreMenu";
import { ReadError } from "../ui/ReadError";
import { SearchField } from "../ui/SearchField";
import { Segmented } from "../ui/Segmented";
import { Loading, Skeleton } from "../ui/Skeleton";
import { useAutomationMenu } from "./AutomationMenu";
import { AutomationSetup, StateMark, usePlace } from "./parts";
import { ProjectChip, ProjectChips } from "./ProjectChip";
import { RunProgress } from "./RunHistory";
import { RunButton, StopButton } from "./RowActions";
import { StatusBadge } from "./StatusBadge";

const FILTERS: { id: AutomationFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "running", label: "Running" },
  { id: "failed", label: "Failed" },
];

/** What stands for a list of the panel while there are no automations to make it from, else null. */
export function usePendingList(): ReactNode {
  const list = useAutomations((s) => s.list);
  const error = useAutomations((s) => s.error);
  const load = useAutomations((s) => s.load);
  const loaded = useWorkspace((s) => s.loaded);
  if (list === null) return error ? <ReadError message={error} onRetry={() => void load()} /> : <ListSkeleton />;
  if (!loaded) return <ListSkeleton />;
  return list.length === 0 ? <NoAutomations /> : null;
}

/** The running and failed automations, with their search and filter, and what shows while there are none. */
export function AutomationList() {
  const list = useAutomations((s) => s.list);
  const pending = usePendingList();
  const query = useAutomations((s) => s.query);
  const setQuery = useAutomations((s) => s.setQuery);
  const filter = useAutomations((s) => s.filter);
  const setFilter = useAutomations((s) => s.setFilter);
  const place = usePlace();
  const executions = executionsOf(list ?? []);
  const shown = shownAutomations(executions, filter, query, place);

  const content = () => {
    if (pending) return pending;
    if (executions.length === 0) {
      return (
        <div className="panel-empty">
          <p>Nothing running or failed</p>
        </div>
      );
    }
    if (shown.length === 0) {
      return (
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
      );
    }
    return (
      <ul className="automation-rows list-section">
        {shown.map((automation) => (
          <AutomationRow key={automation.id} automation={automation} />
        ))}
      </ul>
    );
  };

  return (
    <>
      {executions.length > 0 && (
        <div className="automations-toolbar">
          <SearchField
            label="Search automations"
            placeholder="Search"
            value={query}
            onChange={setQuery}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
          />
          <Segmented label="Show" options={FILTERS} value={filter} onChange={setFilter} />
        </div>
      )}
      <FadeScroll hover className="automations-list" padding={12} top={4}>
        {content()}
      </FadeScroll>
    </>
  );
}

/**
 * What it is on its line; when it runs, or what it is on, and what with on a second one, which shows only while the panel is expanded.
 * `next`: when it will run, on a line that always shows; such a row leads with its status, else with its state.
 */
export function AutomationRow({ automation, next }: { automation: Automation; next?: string }) {
  const { id, name, cron, paused, permission } = automation;
  const state = automationState(automation);
  const run = runningRun(automation);
  // Followed only where it shows, so a shut line doesn't render at each step of the agent.
  const expanded = useUi((s) => s.automationsExpanded);
  const selected = useAutomations((s) => s.open === id);
  const openDialog = useAutomations((s) => s.openDialog);
  const menu = useAutomationMenu(automation);
  const busy = useAutomations((s) => s.busy[id] === "status");
  const setPaused = useAutomations((s) => s.setPaused);
  const folders = targetsOf(automation);

  return (
    <li className={`automation-row hover-item${selected ? " is-selected" : ""}`} onContextMenu={menu.onContextMenu}>
      {next !== undefined && (
        <span className="automation-status">
          <StatusBadge paused={paused} permission={permission} busy={busy} onChange={(to) => void setPaused(id, to)} />
        </span>
      )}
      <button type="button" className="automation-open" aria-haspopup="dialog" onClick={() => openDialog(id)}>
        {next === undefined && (
          <span className="automation-mark">
            <StateMark state={state} />
          </span>
        )}
        <span className="automation-text">
          <span className="automation-title">
            <span className="automation-name truncate">{name}</span>
            {menu.bookmarked && <BookmarkMark />}
            {/* Expanded, there is room for a chip each. */}
            {expanded ? <ProjectChips folders={folders} /> : <ProjectChip folders={folders} />}
          </span>
          {next && (
            <span className="automation-details">
              <span className="automation-meta truncate">{next}</span>
            </span>
          )}
          <span className="automation-more">
            <span className="automation-details">
              {run ? (
                expanded && (
                  <span className="automation-live">
                    <RunProgress run={run} />
                  </span>
                )
              ) : (
                <span className="automation-meta">{describeSchedule(cron)}</span>
              )}
              <AutomationSetup automation={automation} />
            </span>
          </span>
        </span>
      </button>
      <div className="automation-actions">
        <RunButton automation={automation} />
        <StopButton automation={automation} />
        {menu.more}
      </div>
      {menu.dialog}
    </li>
  );
}

function ListSkeleton() {
  return (
    <Loading label="Loading automations" className="list-section">
      {[140, 180, 120].map((width) => (
        <div key={width} className="automation-row">
          <span className="automation-open">
            <span className="automation-mark">
              <Skeleton width={16} height={16} round />
            </span>
            <span className="automation-text">
              <span className="automation-title">
                <Skeleton width={width} />
                <Skeleton width={80} height={20} round />
              </span>
            </span>
          </span>
        </div>
      ))}
    </Loading>
  );
}

function NoAutomations() {
  return (
    <div className="panel-empty">
      <CalendarClock size={22} className="text-3" />
      <p>No automations</p>
      <p className="text-3">Write a prompt, or start from a template.</p>
    </div>
  );
}
