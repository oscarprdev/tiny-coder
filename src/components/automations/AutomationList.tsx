import type { ReactNode } from "react";
import { CalendarClock } from "lucide-react";
import {
  automationState,
  executionsOf,
  runningRun,
  shownAutomations,
  targetsOf,
  timeLeft,
  type AutomationFilter,
} from "../../lib/automations";
import { describeSchedule, formatWhen } from "../../lib/schedule";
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
import { AutomationModel, StateMark, useMinute, usePlace } from "./parts";
import { ProjectChip, ProjectChips } from "./ProjectChip";
import { RunProgress } from "./RunHistory";
import { RunButton, StopButton } from "./RowActions";

const FILTERS: { id: AutomationFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "running", label: "Running" },
  { id: "failed", label: "Failed" },
];

const COLUMNS = ["Title", "Project", "Scheduled", "Model", "Actions"];

/** What stands for a list of the panel while there are no automations to make it from, else null. */
export function usePendingList(table = false): ReactNode {
  const list = useAutomations((s) => s.list);
  const error = useAutomations((s) => s.error);
  const load = useAutomations((s) => s.load);
  const loaded = useWorkspace((s) => s.loaded);
  if (list === null) return error ? <ReadError message={error} onRetry={() => void load()} /> : <ListSkeleton table={table} />;
  if (!loaded) return <ListSkeleton table={table} />;
  return list.length === 0 ? <NoAutomations /> : null;
}

/** The running and failed automations, with their search and filter, and what shows while there are none. */
export function AutomationList() {
  const list = useAutomations((s) => s.list);
  const expanded = useUi((s) => s.automationsExpanded);
  const pending = usePendingList(expanded);
  const query = useAutomations((s) => s.query);
  const setQuery = useAutomations((s) => s.setQuery);
  const filter = useAutomations((s) => s.filter);
  const setFilter = useAutomations((s) => s.setFilter);
  const place = usePlace();
  const now = useMinute();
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
    return <AutomationRows automations={shown} now={now} />;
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

interface RowsProps {
  automations: Automation[];
  now: number;
  /** Those of Upcoming have no mark: none of them is running, and how they last ran is not its matter. */
  upcoming?: boolean;
}

/** A line each, or, while the panel is expanded, a table. */
export function AutomationRows({ automations, now, upcoming = false }: RowsProps) {
  const table = useUi((s) => s.automationsExpanded);
  return (
    <Table table={table}>
      <ul className="automation-rows list-section" role={table ? "rowgroup" : undefined}>
        {automations.map((automation) => (
          <AutomationRow key={automation.id} automation={automation} now={now} table={table} upcoming={upcoming} />
        ))}
      </ul>
    </Table>
  );
}

/** The column names over the rows, which make them a table. */
function Table({ table, children }: { table: boolean; children: ReactNode }) {
  return (
    <div className="automation-table" role={table ? "table" : undefined} aria-label={table ? "Automations" : undefined}>
      {table && (
        <div role="rowgroup">
          <div className="automation-columns automation-head" role="row">
            {COLUMNS.map((column) => (
              <span key={column} className="truncate" role="columnheader">
                {column}
              </span>
            ))}
          </div>
        </div>
      )}
      {children}
    </div>
  );
}

interface RowProps {
  automation: Automation;
  now: number;
  table: boolean;
  upcoming: boolean;
}

function AutomationRow({ automation, now, table, upcoming }: RowProps) {
  const { id, name, cron, timezone, paused, nextRunAt } = automation;
  const run = runningRun(automation);
  const selected = useAutomations((s) => s.open === id);
  const openDialog = useAutomations((s) => s.openDialog);
  const menu = useAutomationMenu(automation);
  const folders = targetsOf(automation);
  const open = () => openDialog(id);
  const left = timeLeft(automation, now);

  // Its hit area is the whole row; what has its own lies over it.
  const title = (
    <button type="button" className="automation-open is-row" aria-haspopup="dialog" onClick={open}>
      {!upcoming && (
        <span className="automation-mark">
          <StateMark state={automationState(automation)} />
        </span>
      )}
      <span className="automation-name truncate">{name}</span>
      {menu.bookmarked && <BookmarkMark />}
    </button>
  );
  const places = (
    <span className="automation-places" onClick={open}>
      {table ? <ProjectChips folders={folders} /> : <ProjectChip folders={folders} />}
    </span>
  );
  const actions = (
    <>
      <RunButton automation={automation} />
      <StopButton automation={automation} />
      {menu.more}
    </>
  );
  const row = `automation-row hover-item${selected ? " is-selected" : ""}`;

  if (!table) {
    return (
      <li className={row} onContextMenu={menu.onContextMenu}>
        {title}
        {places}
        <span className="automation-left">{left}</span>
        <div className="automation-actions">{actions}</div>
        {menu.dialog}
      </li>
    );
  }
  return (
    <li className={`${row} automation-columns`} role="row" onContextMenu={menu.onContextMenu}>
      <div className="automation-cell" role="cell">
        {title}
      </div>
      <div className="automation-cell" role="cell">
        {places}
      </div>
      <div className="automation-cell" role="cell">
        <span className="truncate">{describeSchedule(cron)}</span>
        {run ? (
          <span className="automation-live">
            <RunProgress run={run} />
          </span>
        ) : (
          <>
            {!paused && nextRunAt !== null && <span className="truncate">{formatWhen(nextRunAt, timezone)}</span>}
            <span className="truncate">{left}</span>
          </>
        )}
      </div>
      <div className="automation-cell" role="cell">
        <AutomationModel automation={automation} />
      </div>
      <div className="automation-actions" role="cell">
        {actions}
      </div>
      {menu.dialog}
    </li>
  );
}

function ListSkeleton({ table }: { table: boolean }) {
  return (
    <Loading label="Loading automations">
      <Table table={table}>
        <div className="automation-rows list-section" role={table ? "rowgroup" : undefined}>
          {[140, 180, 120].map((width) => (
            <div key={width} className={`automation-row${table ? " automation-columns" : ""}`} role={table ? "row" : undefined}>
              <span className="automation-open" role={table ? "cell" : undefined}>
                <span className="automation-mark">
                  <Skeleton width={16} height={16} round />
                </span>
                <span className="automation-name skeleton-line">
                  <Skeleton width={width} />
                </span>
              </span>
              {table ? (
                [80, 110, 90].map((cell) => (
                  <span key={cell} className="automation-cell" role="cell">
                    <Skeleton width={cell} />
                  </span>
                ))
              ) : (
                <Skeleton width={80} height={20} round />
              )}
            </div>
          ))}
        </div>
      </Table>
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
