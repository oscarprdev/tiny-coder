import { useEffect, useLayoutEffect, useRef, useState, type AnimationEvent, type CSSProperties } from "react";
import { ChevronDown, CornerDownRight, SquarePen, X } from "lucide-react";
import {
  galleryItems,
  galleryView,
  pageOf,
  removedCount,
  templatesLeft,
  type GalleryFilter,
  type GalleryItem,
} from "../../lib/automationGallery";
import { automationState, goingRuns, stepsOf, targetsOf } from "../../lib/automations";
import type { AutomationTemplate } from "../../lib/automationTemplates";
import { focusBeside } from "../../lib/focusBeside";
import { describeSchedule, shortSchedule } from "../../lib/schedule";
import type { Automation, Project } from "../../lib/types";
import { useLeave } from "../../lib/useLeave";
import { useAutomationPrefs } from "../../store/automationPrefs";
import { useAutomations } from "../../store/automations";
import { useWorkspace } from "../../store/workspace";
import { Menu, MenuItem, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { useMoreMenu } from "../ui/MoreMenu";
import { Pager } from "../ui/Pager";
import { ReadError } from "../ui/ReadError";
import { SearchField } from "../ui/SearchField";
import { Segmented } from "../ui/Segmented";
import { Loading, Skeleton } from "../ui/Skeleton";
import { useTooltip } from "../ui/Tooltip";
import { useAutomationMenu } from "./AutomationMenu";
import { StateMark, usePlace } from "./parts";
import { ProjectChip } from "./ProjectChip";
import { StatusBadge } from "./StatusBadge";
import { TemplateDialog } from "./TemplateDialog";

/** The most lines a card lists of what runs after it. */
const STEPS_SHOWN = 5;

const FILTERS: { id: GalleryFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "ready", label: "Ready" },
  { id: "draft", label: "Draft" },
  { id: "templates", label: "Templates" },
];

interface GalleryProps {
  onPick: (template: AutomationTemplate) => void;
}

/** Under the composer: the user's automations and the templates, filtered, searched and a page at a time. */
export function AutomationGallery({ onPick }: GalleryProps) {
  const filter = useAutomations((s) => s.gallery);
  const setFilter = useAutomations((s) => s.setGallery);
  const project = useAutomations((s) => s.galleryProject);
  const setProject = useAutomations((s) => s.setGalleryProject);
  const query = useAutomations((s) => s.galleryQuery);
  const setQuery = useAutomations((s) => s.setGalleryQuery);
  const page = useAutomations((s) => s.galleryPage);
  const turn = useAutomations((s) => s.galleryTurn);
  const turnPage = useAutomations((s) => s.turnGalleryPage);
  const clampPage = useAutomations((s) => s.clampGalleryPage);
  const reset = useAutomations((s) => s.resetGallery);
  const registered = useAutomations((s) => s.registered);
  const error = useAutomations((s) => s.error);
  const load = useAutomations((s) => s.load);
  const removed = useAutomationPrefs((s) => s.removedTemplates);
  const list = useAutomationsRead();
  const projects = useWorkspace((s) => s.projects);
  const place = usePlace();

  const hasTemplates = templatesLeft(removed, registered).length > 0;
  const view = galleryView(filter, project, hasTemplates, projects);
  const items = galleryItems({ ...view, query }, list ?? [], removed, registered, place);
  const { shown, page: at, pages } = pageOf(items, page);
  // The templates don't wait for the automations.
  const waiting = list === null && view.filter !== "templates";

  useEffect(() => {
    if (!waiting && at !== page) clampPage(at);
  }, [waiting, at, page, clampPage]);

  const content = () => {
    if (waiting) return error ? <ReadError message={error} onRetry={() => void load()} /> : <Waiting />;
    if (shown.length === 0) return <Empty view={view} query={query} onClear={reset} />;
    // A new key is a new grid: the old one fades out as this one fades in. Typing keeps it.
    return <Grid key={`${view.filter}|${view.projectId}|${turn}`} items={shown} onPick={onPick} />;
  };

  return (
    <section className="automation-gallery" aria-label="Automations and templates" data-focus-area>
      <div className="gallery-bar">
        <Segmented
          scrolls
          label="Show"
          options={hasTemplates ? FILTERS : FILTERS.filter((f) => f.id !== "templates")}
          value={view.filter}
          onChange={setFilter}
        />
        {projects.length > 0 && <ProjectFilter projects={projects} value={view.projectId} onPick={setProject} />}
        <SearchField
          label="Search automations and templates"
          placeholder="Search"
          value={query}
          onChange={setQuery}
          onKeyDown={(e) => e.key === "Escape" && setQuery("")}
        />
      </div>
      <div className="gallery-area">{content()}</div>
      <div className="gallery-footer">
        <Removed />
        <Pager page={at} pages={pages} onTurn={turnPage} />
      </div>
    </section>
  );
}

interface ProjectFilterProps {
  projects: Project[];
  value: string | null;
  onPick: (projectId: string | null) => void;
}

function ProjectFilter({ projects, value, onPick }: ProjectFilterProps) {
  const menu = useMenuAnchor();
  const button = useRef<HTMLButtonElement>(null);
  const name = projects.find((p) => p.id === value)?.name ?? "All projects";
  const close = () => {
    menu.close();
    button.current?.focus();
  };
  const item = (id: string | null, label: string) => (
    <MenuItem
      key={id ?? ""}
      label={label}
      checked={id === value}
      onSelect={() => {
        close();
        onPick(id);
      }}
    />
  );

  return (
    <>
      <button
        ref={button}
        type="button"
        className="btn btn-sm gallery-project"
        aria-label={`Project: ${name}`}
        aria-haspopup="menu"
        aria-expanded={menu.anchor !== null}
        onClick={(e) => (menu.anchor ? menu.close() : menu.openAt(e))}
      >
        <span className="truncate">{name}</span>
        <ChevronDown size={11} />
      </button>
      {menu.anchor && (
        <Menu anchor={menu.anchor} width={200} className="chat-menu" onClose={close}>
          <div className="menu-scroll">
            {item(null, "All projects")}
            {projects.map((p) => item(p.id, p.name))}
          </div>
        </Menu>
      )}
    </>
  );
}

interface EmptyProps {
  view: { filter: GalleryFilter; projectId: string | null };
  query: string;
  onClear: () => void;
}

function Empty({ view: { filter, projectId }, query, onClear }: EmptyProps) {
  const isUnfiltered = projectId === null && query.trim() === "";
  if (isUnfiltered && filter === "all") {
    return (
      <div className="gallery-empty">
        <p className="text-2">No automations yet</p>
        <p className="text-3">Write a prompt, or start from a template.</p>
      </div>
    );
  }
  return (
    <div className="gallery-empty">
      <p className="text-2">{query.trim() ? `Nothing matches “${query.trim()}”` : "Nothing matches"}</p>
      <button
        type="button"
        className="btn btn-sm"
        onClick={(e) => {
          // The button goes once something matches.
          window.setTimeout(focusBeside(e.currentTarget));
          onClear();
        }}
      >
        Clear
      </button>
    </div>
  );
}

/** The automations, null until they and the projects that name their places are read. */
function useAutomationsRead(): Automation[] | null {
  const list = useAutomations((s) => s.list);
  const loaded = useWorkspace((s) => s.loaded);
  return loaded ? list : null;
}

/** The cards of a page. Those it starts with fade in one after the other, later ones at once. */
function Grid({ items, onPick }: GalleryProps & { items: GalleryItem[] }) {
  const ref = useRef<HTMLUListElement>(null);
  useLeave(ref);
  const [entered, setEntered] = useState(false);
  useEffect(() => setEntered(true), []);

  return (
    <ul ref={ref} className="gallery-grid">
      {items.map((item, index) =>
        item.kind === "automation" ? (
          <AutomationCard key={item.automation.id} automation={item.automation} index={index} late={entered} />
        ) : (
          <TemplateCard key={item.template.id} template={item.template} index={index} late={entered} onPick={onPick} />
        ),
      )}
    </ul>
  );
}

interface Enters {
  /** Its place in reading order, which the fades follow. */
  index: number;
  /** It came after its grid did, so it waits for none. */
  late: boolean;
}

/**
 * What both cards share. The fade one comes in with is played once: an element that is moved plays its
 * animations again, and a run can reorder the cards. One that goes leaves the focus to its neighbour.
 */
function useCard({ index, late }: Enters) {
  const [wasLate] = useState(late);
  const [isIn, setIn] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    const card = ref.current;
    return () => {
      // Its status can take it out of the filter with the focus still on its badge.
      if (card?.contains(document.activeElement)) window.setTimeout(focusBeside(card));
    };
  }, []);
  return {
    ref,
    className: `gallery-card${wasLate ? " is-late" : ""}${isIn ? " is-in" : ""}`,
    style: { "--i": index } as CSSProperties,
    onAnimationEnd: (e: AnimationEvent) => e.target === e.currentTarget && setIn(true),
  };
}

function Waiting() {
  return (
    <Loading label="Loading automations" className="gallery-grid">
      {[130, 170, 150, 110].map((width) => (
        <div key={width} className="gallery-card">
          <span className="gallery-open skeleton-line">
            <Skeleton width={width} />
          </span>
          <span className="gallery-about skeleton-line">
            <Skeleton width={width + 60} />
          </span>
          <span className="gallery-foot">
            <Skeleton width={70} height={22} round />
            <Skeleton width={70} height={20} round />
            <Skeleton width={50} />
          </span>
        </div>
      ))}
    </Loading>
  );
}

/** How often it comes round, the whole schedule in its tooltip. A click on it is one on the card. */
function When({ cron, onOpen }: { cron: string; onOpen: () => void }) {
  const { handlers, tooltip } = useTooltip(describeSchedule(cron));
  return (
    <span className="gallery-time truncate" {...handlers} onClick={onOpen}>
      {shortSchedule(cron)}
      {tooltip}
    </span>
  );
}

function AutomationCard({ automation, ...enters }: Enters & { automation: Automation }) {
  const { id, name, prompt, cron, paused, permission } = automation;
  const openDialog = useAutomations((s) => s.openDialog);
  const busy = useAutomations((s) => s.busy[id] === "status");
  const setPaused = useAutomations((s) => s.setPaused);
  const list = useAutomations((s) => s.list) ?? [];
  const { onContextMenu, more, dialog } = useAutomationMenu(automation);
  const card = useCard(enters);
  const open = () => openDialog(id);

  return (
    <li {...card} onContextMenu={onContextMenu}>
      {/* Its hit area is the whole card; what has its own lies over it. */}
      <button type="button" className="gallery-open" aria-haspopup="dialog" onClick={open}>
        <span className="truncate">{name}</span>
        <StateMark state={automationState(automation, goingRuns(automation, list))} />
      </button>
      <span className="gallery-about truncate">{prompt}</span>
      <LinkedSteps automation={automation} />
      <span className="gallery-foot">
        <StatusBadge paused={paused} permission={permission} busy={busy} onChange={(to) => void setPaused(id, to)} />
        <span className="gallery-places" onClick={open}>
          <ProjectChip folders={targetsOf(automation)} />
        </span>
        <When cron={cron} onOpen={open} />
      </span>
      <span className="gallery-corner">{more}</span>
      {dialog}
    </li>
  );
}

/** What runs after it, one under another. A click opens the link dialog, as the menu does. */
function LinkedSteps({ automation }: { automation: Automation }) {
  const list = useAutomations((s) => s.list) ?? [];
  const openWorkflow = useAutomations((s) => s.openWorkflow);
  const steps = stepsOf(automation, list);
  if (steps.length === 0) return null;
  // One that would be hidden alone takes the line that says so.
  const shown = steps.length > STEPS_SHOWN ? steps.slice(0, STEPS_SHOWN - 1) : steps;
  const hidden = steps.length - shown.length;
  return (
    <ol className="gallery-steps list-section" aria-label="Linked automations" onClick={() => openWorkflow(automation.id)}>
      {shown.map((step) => (
        <li key={step.id}>
          <CornerDownRight size={12} />
          <span className="truncate">{step.name}</span>
        </li>
      ))}
      {hidden > 0 && <li className="gallery-steps-more">{hidden} more</li>}
    </ol>
  );
}

function TemplateCard({ template, onPick, ...enters }: GalleryProps & Enters & { template: AutomationTemplate }) {
  const { id, name, description, cron } = template;
  const remove = useAutomationPrefs((s) => s.removeTemplate);
  const editing = useAutomations((s) => s.template === id);
  const openTemplate = useAutomations((s) => s.openTemplate);
  const close = useAutomations((s) => s.close);
  const { onContextMenu, more } = useMoreMenu((pick) => (
    <>
      <MenuItem icon={<SquarePen size={14} />} label="Use template" onSelect={pick(() => onPick(template))} />
      <MenuSeparator />
      <MenuItem icon={<X size={14} />} label="Remove" onSelect={pick(() => remove(id))} />
    </>
  ));
  const card = useCard(enters);
  const open = () => openTemplate(id);

  return (
    <li {...card} onContextMenu={onContextMenu}>
      <button type="button" className="gallery-open" aria-haspopup="dialog" onClick={open}>
        <span className="truncate">{name}</span>
      </button>
      <span className="gallery-about truncate">{description}</span>
      <span className="gallery-foot">
        <When cron={cron} onOpen={open} />
      </span>
      <span className="gallery-corner">{more}</span>
      {editing && <TemplateDialog template={template} onClose={close} />}
    </li>
  );
}

/** The way back for the templates that were removed. */
function Removed() {
  const count = useAutomationPrefs((s) => removedCount(s.removedTemplates));
  const restore = useAutomationPrefs((s) => s.restoreTemplates);
  if (count === 0) return null;
  return (
    <p className="gallery-removed">
      {count === 1 ? "1 template removed" : `${count} templates removed`}
      <button
        type="button"
        className="btn btn-sm"
        onClick={(e) => {
          // The button goes once there is nothing to restore.
          window.setTimeout(focusBeside(e.currentTarget));
          restore();
        }}
      >
        Restore
      </button>
    </p>
  );
}
