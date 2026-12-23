import { CalendarClock, Ellipsis, Pause, Pencil, Play, Square, Trash2 } from "lucide-react";
import { automationState, runningRun, shownAutomations, STARTERS, type AutomationFilter } from "../../lib/automations";
import { describeSchedule, formatWhen, timeUntil } from "../../lib/schedule";
import type { Automation } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { useShortcutLabel } from "../../store/shortcuts";
import { useWorkspace } from "../../store/workspace";
import { Elapsed } from "../chat/Elapsed";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { ReadError } from "../ui/ReadError";
import { SearchField } from "../ui/SearchField";
import { Segmented } from "../ui/Segmented";
import { Loading, Skeleton } from "../ui/Skeleton";
import { FadeScroll } from "../ui/FadeScroll";
import { StateMark, usePlace } from "./parts";
import { useAutomationActions } from "./useAutomationActions";

const FILTERS: { id: AutomationFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "paused", label: "Paused" },
  { id: "failed", label: "Failed" },
];

/** The automations, with their search and filter, and what shows while there are none. */
export function AutomationList({ now }: { now: number }) {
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
        <div className="empty-state">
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
      <ul className="automation-list list-section">
        {shown.map((automation) => (
          <AutomationRow key={automation.id} automation={automation} place={place(automation)} now={now} />
        ))}
      </ul>
    );
  };

  return (
    <div className="automations-main">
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
      <FadeScroll hover className="automations-scroll" padding={16} top={4}>
        <div className="automations-column">{content()}</div>
      </FadeScroll>
    </div>
  );
}

function AutomationRow({ automation, place, now }: { automation: Automation; place: string; now: number }) {
  const { id, name, cron, paused, nextRunAt, timezone } = automation;
  const selected = useAutomations((s) => s.open?.id === id);
  const openDetail = useAutomations((s) => s.openDetail);
  const actions = useAutomationActions(automation);
  const menu = useMenuAnchor();
  const run = runningRun(automation);

  const pick = (action: () => void) => () => {
    menu.close();
    action();
  };

  return (
    <li
      className={`automation-row hover-item${selected ? " is-selected" : ""}`}
      data-automation={id}
      onContextMenu={(e) => menu.openAt(e, "pointer")}
    >
      <button type="button" className="automation-open" aria-current={selected || undefined} onClick={() => openDetail(id)}>
        <span className="automation-mark">
          <StateMark state={automationState(automation)} />
        </span>
        <span className="automation-text">
          <span className="automation-name truncate">{name}</span>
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
      <span className="automation-slot">
        <IconButton label="More" size="sm" onClick={(e) => menu.openAt(e)}>
          <Ellipsis size={14} />
        </IconButton>
      </span>

      {menu.anchor && (
        <Menu anchor={menu.anchor} width={180} onClose={menu.close}>
          {actions.running ? (
            <MenuItem icon={<Square size={14} />} label="Stop" disabled={!actions.canStop} onSelect={pick(actions.stop)} />
          ) : (
            <MenuItem icon={<Play size={14} />} label="Run now" disabled={!!actions.busy} onSelect={pick(actions.runNow)} />
          )}
          <MenuItem
            icon={paused ? <CalendarClock size={14} /> : <Pause size={14} />}
            label={paused ? "Resume" : "Pause"}
            disabled={!!actions.busy}
            onSelect={pick(actions.togglePaused)}
          />
          <MenuItem icon={<Pencil size={14} />} label="Edit" onSelect={pick(actions.edit)} />
          <MenuSeparator />
          <MenuItem icon={<Trash2 size={14} />} label="Delete" danger onSelect={pick(actions.askDelete)} />
        </Menu>
      )}
      {actions.dialog}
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
  const openProject = useWorkspace((s) => s.openProject);
  const hasProject = useWorkspace((s) => s.projects.length > 0);
  const openForm = useAutomations((s) => s.openForm);
  const draft = useAutomations((s) => s.drafts.new);
  const startFrom = useAutomations((s) => s.startFrom);
  const openProjectKey = useShortcutLabel("openProject");

  return (
    <div className="empty-state">
      <CalendarClock size={22} className="text-3" />
      <h2>No automations</h2>
      <p>Prompts an agent runs on a schedule.</p>
      {hasProject ? (
        <>
          <button type="button" className="btn btn-primary" onClick={() => openForm(null)}>
            New automation
          </button>
          <div className="automation-starters">
            {STARTERS.map((starter) => (
              <button
                key={starter.name}
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  // What was typed in a new one stays.
                  if (draft?.name || draft?.prompt) openForm(null);
                  else startFrom(starter);
                }}
              >
                {starter.name}
              </button>
            ))}
          </div>
        </>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => void openProject()}>
          Open project
          {openProjectKey && <kbd>{openProjectKey}</kbd>}
        </button>
      )}
    </div>
  );
}
