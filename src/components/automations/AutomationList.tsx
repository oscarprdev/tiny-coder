import { CalendarClock } from "lucide-react";
import { automationState, runningRun, shownAutomations, type AutomationFilter } from "../../lib/automations";
import { describeSchedule, formatWhen, timeUntil } from "../../lib/schedule";
import type { Automation } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { useWorkspace } from "../../store/workspace";
import { Elapsed } from "../chat/Elapsed";
import { FadeScroll } from "../ui/FadeScroll";
import { BookmarkMark } from "../ui/MoreMenu";
import { ReadError } from "../ui/ReadError";
import { SearchField } from "../ui/SearchField";
import { Segmented } from "../ui/Segmented";
import { Loading, Skeleton } from "../ui/Skeleton";
import { useAutomationMenu } from "./AutomationMenu";
import { StateMark, useMinute, usePlace } from "./parts";

const FILTERS: { id: AutomationFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "paused", label: "Paused" },
  { id: "failed", label: "Failed" },
];

/** The automations, with their search and filter, and what shows while there are none. */
export function AutomationList() {
  const now = useMinute();
  const list = useAutomations((s) => s.list);
  const error = useAutomations((s) => s.error);
  const load = useAutomations((s) => s.load);
  const query = useAutomations((s) => s.query);
  const setQuery = useAutomations((s) => s.setQuery);
  const filter = useAutomations((s) => s.filter);
  const setFilter = useAutomations((s) => s.setFilter);
  const loaded = useWorkspace((s) => s.loaded);
  const place = usePlace();
  const shown = shownAutomations(list ?? [], filter, query, place);

  const content = () => {
    if (list === null) return error ? <ReadError message={error} onRetry={() => void load()} /> : <ListSkeleton />;
    if (!loaded) return <ListSkeleton />;
    if (list.length === 0) return <NoAutomations />;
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
          <AutomationRow key={automation.id} automation={automation} place={place(automation)} now={now} />
        ))}
      </ul>
    );
  };

  return (
    <>
      {!!list?.length && (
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

function AutomationRow({ automation, place, now }: { automation: Automation; place: string; now: number }) {
  const { id, name, cron, paused, nextRunAt, timezone } = automation;
  const selected = useAutomations((s) => s.open === id);
  const openDialog = useAutomations((s) => s.openDialog);
  const menu = useAutomationMenu(automation);
  const run = runningRun(automation);

  return (
    <li className={`automation-row hover-item${selected ? " is-selected" : ""}`} onContextMenu={menu.onContextMenu}>
      <button type="button" className="automation-open" aria-haspopup="dialog" onClick={() => openDialog(id)}>
        <span className="automation-mark">
          <StateMark state={automationState(automation)} />
        </span>
        <span className="automation-text">
          <span className="automation-title">
            <span className="automation-name truncate">{name}</span>
            {menu.bookmarked && <BookmarkMark />}
          </span>
          <span className="automation-meta truncate">
            {describeSchedule(cron)} · {place}
          </span>
        </span>
        <span className="automation-next">
          {run ? (
            <Elapsed since={run.startedAt} />
          ) : paused ? (
            "Paused"
          ) : nextRunAt !== null ? (
            <span title={formatWhen(nextRunAt, timezone)}>{timeUntil(nextRunAt, now)}</span>
          ) : null}
        </span>
      </button>
      <span className="automation-slot">{menu.more}</span>
      {menu.dialog}
    </li>
  );
}

export function ListSkeleton() {
  return (
    <Loading label="Loading automations" className="list-section">
      {[140, 180, 120].map((width) => (
        <div key={width} className="automation-row">
          <span className="automation-open">
            <span className="automation-mark">
              <Skeleton width={16} height={16} round />
            </span>
            <span className="automation-text">
              <span className="skeleton-line">
                <Skeleton width={width} />
              </span>
              <span className="skeleton-line">
                <Skeleton width={width + 60} />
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
