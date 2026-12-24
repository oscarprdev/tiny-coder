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
import { describeSchedule } from "../../lib/schedule";
import type { Automation } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { FadeScroll } from "../ui/FadeScroll";
import { ReadError } from "../ui/ReadError";
import { SearchField } from "../ui/SearchField";
import { Segmented } from "../ui/Segmented";
import { Loading, Skeleton } from "../ui/Skeleton";
import { useAutomationMenu } from "./AutomationMenu";
import { AutomationModel, StateMark, useMinute, usePlace } from "./parts";
import { ProjectChip } from "./ProjectChip";
import { RunProgress } from "./RunHistory";
import { RunStop } from "./RowActions";

const FILTERS: { id: AutomationFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "running", label: "Running" },
  { id: "failed", label: "Failed" },
];

/** How the rows of Executions and Upcoming show, which follows the panel. */
type RowShape = "collapsed" | "expanded";

/**
 * What stands for a list of the panel while there are no automations to make it from, else null.
 * `shape` is that of its rows; History's have none.
 */
export function usePendingList(shape?: RowShape): ReactNode {
  const list = useAutomations((s) => s.list);
  const error = useAutomations((s) => s.error);
  const load = useAutomations((s) => s.load);
  const loaded = useWorkspace((s) => s.loaded);
  if (list === null) return error ? <ReadError message={error} onRetry={() => void load()} /> : <ListSkeleton shape={shape} />;
  if (!loaded) return <ListSkeleton shape={shape} />;
  return list.length === 0 ? <NoAutomations /> : null;
}

export const useRowShape = (): RowShape => (useUi((s) => s.automationsExpanded) ? "expanded" : "collapsed");

/** The running and failed automations, with their search and filter, and what shows while there are none. */
export function AutomationList() {
  const list = useAutomations((s) => s.list);
  const pending = usePendingList(useRowShape());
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

/** A line each, with more on it while the panel is expanded. */
export function AutomationRows({ automations, now, upcoming = false }: RowsProps) {
  const expanded = useRowShape() === "expanded";
  return (
    <ul className="automation-rows list-section">
      {automations.map((automation) => (
        <AutomationRow key={automation.id} automation={automation} now={now} expanded={expanded} upcoming={upcoming} />
      ))}
    </ul>
  );
}

interface RowProps {
  automation: Automation;
  now: number;
  expanded: boolean;
  upcoming: boolean;
}

function AutomationRow({ automation, now, expanded, upcoming }: RowProps) {
  const { id, name, cron } = automation;
  const run = runningRun(automation);
  const selected = useAutomations((s) => s.open === id);
  const openDialog = useAutomations((s) => s.openDialog);
  const menu = useAutomationMenu(automation);
  const open = () => openDialog(id);
  const left = timeLeft(automation, now);

  return (
    <li className={`automation-row is-line hover-item${selected ? " is-selected" : ""}`} onContextMenu={menu.onContextMenu}>
      {/* Its hit area is the whole row; what has its own lies over it. */}
      <button type="button" className="automation-open is-row" aria-haspopup="dialog" onClick={open}>
        {!upcoming && (
          <span className="automation-mark">
            <StateMark state={automationState(automation)} />
          </span>
        )}
        <span className="automation-name truncate">{name}</span>
      </button>
      <span className="automation-places" onClick={open}>
        <ProjectChip folders={targetsOf(automation)} />
      </span>
      {expanded ? (
        <>
          <span className="automation-when">
            {run ? <RunProgress run={run} /> : <span className="truncate">{`${describeSchedule(cron)} · ${left}`}</span>}
          </span>
          <AutomationModel automation={automation} />
        </>
      ) : (
        <span className="automation-left">{left}</span>
      )}
      <div className="automation-actions">
        <RunStop automation={automation} labelled={expanded} />
        {menu.more}
      </div>
      {menu.dialog}
    </li>
  );
}

function ListSkeleton({ shape }: { shape?: RowShape }) {
  return (
    <Loading label="Loading automations">
      <div className="automation-rows list-section">
        {[140, 180, 120].map((width) => (
          <div key={width} className={`automation-row${shape ? " is-line" : ""}`}>
            <span className={`automation-open${shape ? " is-row" : ""}`}>
              <span className="automation-mark">
                <Skeleton width={16} height={16} round />
              </span>
              <span className="automation-name skeleton-line">
                <Skeleton width={width} />
              </span>
            </span>
            <Skeleton width={80} height={20} round />
            {shape === "expanded" && (
              <>
                <span className="automation-when skeleton-line">
                  <Skeleton width={150} />
                </span>
                <span className="automation-model skeleton-line">
                  <Skeleton width={130} />
                </span>
              </>
            )}
            {shape === "collapsed" && (
              <span className="automation-left skeleton-line">
                <Skeleton width={40} />
              </span>
            )}
            {shape && (
              <span className="automation-actions">
                {(shape === "expanded" ? [54, 58, 22] : [22, 22, 22]).map((button, i) => (
                  <Skeleton key={i} width={button} height={shape === "expanded" && i < 2 ? 24 : 22} />
                ))}
              </span>
            )}
          </div>
        ))}
      </div>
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
