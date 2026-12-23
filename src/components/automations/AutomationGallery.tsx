import { useMemo, type ReactNode } from "react";
import { SquarePen, X } from "lucide-react";
import { automationsOf, removedCount, searchTemplates, templatesOf, type GalleryTab } from "../../lib/automationGallery";
import { automationState, shownAutomations, targetsOf } from "../../lib/automations";
import type { AutomationTemplate } from "../../lib/automationTemplates";
import { focusBeside } from "../../lib/focusBeside";
import { describeSchedule } from "../../lib/schedule";
import type { Automation } from "../../lib/types";
import { useAutomationPrefs } from "../../store/automationPrefs";
import { useAutomations } from "../../store/automations";
import { useWorkspace } from "../../store/workspace";
import { MenuItem, MenuSeparator } from "../ui/Menu";
import { BookmarkItem, BookmarkMark, useMoreMenu } from "../ui/MoreMenu";
import { ReadError } from "../ui/ReadError";
import { SearchField } from "../ui/SearchField";
import { Segmented } from "../ui/Segmented";
import { Loading, Skeleton } from "../ui/Skeleton";
import { useAutomationMenu } from "./AutomationMenu";
import { CATEGORIES, CATEGORY_IDS } from "./CategoryPicker";
import { StateMark, usePlace } from "./parts";
import { ProjectChip } from "./ProjectChip";
import { StatusBadge } from "./StatusBadge";
import { TemplateDialog } from "./TemplateDialog";

const TABS: { id: GalleryTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "bookmarked", label: "Bookmarked" },
  ...CATEGORY_IDS.map((id) => ({ id, label: CATEGORIES[id] })),
];

interface GalleryProps {
  onPick: (template: AutomationTemplate) => void;
}

/**
 * Under the composer: all the user's automations, then they and the templates by category and those
 * bookmarked, and a search over all of them.
 */
export function AutomationGallery({ onPick }: GalleryProps) {
  const tab = useAutomations((s) => s.gallery);
  const setTab = useAutomations((s) => s.setGallery);
  const query = useAutomations((s) => s.galleryQuery);
  const setQuery = useAutomations((s) => s.setGalleryQuery);
  const searching = query.trim() !== "";

  return (
    <section className="automation-gallery" aria-label="Automations and templates" data-focus-area>
      <div className="gallery-bar">
        {/* A search is over all of it, so no tab is in effect. */}
        <Segmented scrolls label="Show" options={TABS} value={searching ? null : tab} onChange={setTab} />
        <SearchField
          label="Search automations and templates"
          placeholder="Search"
          value={query}
          onChange={setQuery}
          onKeyDown={(e) => e.key === "Escape" && setQuery("")}
        />
      </div>
      {searching ? (
        <Results query={query} onPick={onPick} onClear={() => setQuery("")} />
      ) : (
        <Shelf key={tab} tab={tab} onPick={onPick} />
      )}
      <Removed />
    </section>
  );
}

/** What a tab has: the user's automations, then the templates. */
function Shelf({ tab, onPick }: GalleryProps & { tab: GalleryTab }) {
  const marks = useAutomationPrefs();
  const list = useAutomationsRead();
  const error = useAutomations((s) => s.error);
  const registered = useAutomations((s) => s.registered);
  const automations = automationsOf(tab, list ?? [], marks);
  // Until it is read which have an automation, none shows rather than one that has.
  const templates = registered ? templatesOf(tab, marks, registered) : [];
  const isEmpty = automations.length + templates.length === 0;
  // The templates don't wait for them, only what is known to have some or can't be read.
  const waiting =
    list === null && (registered === null || (tab === "bookmarked" ? marks.bookmarkedAutomations.length > 0 : error !== null || isEmpty));

  if (!waiting && isEmpty) return <Empty tab={tab} />;
  return (
    <>
      {waiting && <Waiting />}
      {!isEmpty && (
        <Grid>
          {automations.map((automation) => (
            <AutomationCard key={automation.id} automation={automation} />
          ))}
          {templates.map((template) => (
            <TemplateCard key={template.id} template={template} onPick={onPick} />
          ))}
        </Grid>
      )}
    </>
  );
}

function Empty({ tab }: { tab: GalleryTab }) {
  if (tab === "all") {
    return (
      <div className="gallery-empty">
        <p className="text-2">No automations yet</p>
        <p className="text-3">Write a prompt, or start from a template.</p>
      </div>
    );
  }
  if (tab !== "bookmarked") return <p className="gallery-empty text-2">Nothing in {CATEGORIES[tab]}</p>;
  return (
    <div className="gallery-empty">
      <p className="text-2">No bookmarks yet</p>
      <p className="text-3">Add one from the 3 dots of an automation or a template.</p>
    </div>
  );
}

function Results({ query, onPick, onClear }: GalleryProps & { query: string; onClear: () => void }) {
  const marks = useAutomationPrefs();
  const list = useAutomationsRead();
  const place = usePlace();
  const automations = useMemo(() => shownAutomations(list ?? [], "all", query, place), [list, query, place]);
  const registered = useAutomations((s) => s.registered);
  const templates = registered ? searchTemplates(query, marks, registered) : [];

  if (list !== null && automations.length + templates.length === 0) {
    return (
      <div className="gallery-empty">
        <p className="text-2">Nothing matches “{query.trim()}”</p>
        <button type="button" className="btn btn-sm" onClick={onClear}>
          Clear
        </button>
      </div>
    );
  }
  return (
    <>
      {(list === null || automations.length > 0) && (
        <Group title="My automations">
          {list === null ? (
            <Waiting />
          ) : (
            <Grid>
              {automations.map((automation) => (
                <AutomationCard key={automation.id} automation={automation} />
              ))}
            </Grid>
          )}
        </Group>
      )}
      {templates.length > 0 && (
        <Group title="Templates">
          <Grid>
            {templates.map((template) => (
              <TemplateCard key={template.id} template={template} onPick={onPick} />
            ))}
          </Grid>
        </Group>
      )}
    </>
  );
}

/** The automations, null until they and the projects that name their places are read. */
function useAutomationsRead(): Automation[] | null {
  const list = useAutomations((s) => s.list);
  const loaded = useWorkspace((s) => s.loaded);
  return loaded ? list : null;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="gallery-group" aria-label={title}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

const Grid = ({ children }: { children: ReactNode }) => <ul className="gallery-grid fade-list">{children}</ul>;

/** In the place of the user's automations while they are read, or when they can't be. */
function Waiting() {
  const error = useAutomations((s) => s.error);
  const load = useAutomations((s) => s.load);
  if (error) return <ReadError message={error} onRetry={() => void load()} />;
  return (
    <Loading label="Loading automations" className="gallery-grid">
      {[130, 170].map((width) => (
        <div key={width} className="gallery-card">
          <div className="gallery-open">
            <span className="gallery-lead">
              <Skeleton width={84} height={26} round />
            </span>
            <span className="gallery-title skeleton-line">
              <Skeleton width={width} />
            </span>
            <span className="gallery-about skeleton-line">
              <Skeleton width={width + 60} />
            </span>
            <span className="gallery-foot skeleton-line">
              <Skeleton width={110} />
              <Skeleton width={70} height={20} round />
            </span>
          </div>
        </div>
      ))}
    </Loading>
  );
}

const When = ({ cron }: { cron: string }) => <span className="truncate">{describeSchedule(cron)}</span>;

function AutomationCard({ automation }: { automation: Automation }) {
  const { id, paused, permission } = automation;
  const openDialog = useAutomations((s) => s.openDialog);
  const busy = useAutomations((s) => s.busy[id] === "status");
  const setPaused = useAutomations((s) => s.setPaused);
  const { bookmarked, onContextMenu, more, dialog } = useAutomationMenu(automation);

  return (
    <li className="gallery-card" onContextMenu={onContextMenu}>
      <button type="button" className="gallery-open" aria-haspopup="dialog" onClick={() => openDialog(id)}>
        {/* The badge's room: a button can't hold another, so it lies over the card. */}
        <span className="gallery-lead" aria-hidden />
        <span className="gallery-title">
          <span className="gallery-name">{automation.name}</span>
        </span>
        <span className="gallery-about">
          <span className="gallery-prompt">{automation.prompt}</span>
        </span>
        <span className="gallery-foot">
          <StateMark state={automationState(automation)} />
          <When cron={automation.cron} />
          <span className="gallery-places">
            <ProjectChip folders={targetsOf(automation)} />
          </span>
        </span>
      </button>
      <span className="gallery-badge">
        <StatusBadge paused={paused} permission={permission} busy={busy} onChange={(to) => void setPaused(id, to)} />
      </span>
      <span className="gallery-corner">
        {bookmarked && <BookmarkMark />}
        {more}
      </span>
      {dialog}
    </li>
  );
}

function TemplateCard({ template, onPick }: GalleryProps & { template: AutomationTemplate }) {
  const { id, name, description, cron } = template;
  const bookmarked = useAutomationPrefs((s) => s.bookmarkedTemplates.includes(id));
  const toggleBookmark = useAutomationPrefs((s) => s.toggleTemplate);
  const remove = useAutomationPrefs((s) => s.removeTemplate);
  const editing = useAutomations((s) => s.template === id);
  const openTemplate = useAutomations((s) => s.openTemplate);
  const close = useAutomations((s) => s.close);
  const { onContextMenu, more } = useMoreMenu((pick) => (
    <>
      <MenuItem icon={<SquarePen size={14} />} label="Use template" onSelect={pick(() => onPick(template))} />
      <BookmarkItem on={bookmarked} onSelect={pick(() => toggleBookmark(id))} />
      <MenuSeparator />
      <MenuItem icon={<X size={14} />} label="Remove" onSelect={pick(() => remove(id))} />
    </>
  ));

  return (
    <li className="gallery-card" onContextMenu={onContextMenu}>
      <button type="button" className="gallery-open" aria-haspopup="dialog" onClick={() => openTemplate(id)}>
        <span className="gallery-title">
          <span className="gallery-name">{name}</span>
        </span>
        <span className="gallery-about">{description}</span>
        <span className="gallery-foot">
          <When cron={cron} />
        </span>
      </button>
      <span className="gallery-corner">
        {bookmarked && <BookmarkMark />}
        {more}
      </span>
      {editing && <TemplateDialog template={template} onClose={close} />}
    </li>
  );
}

/** The way back for the templates that were removed. */
function Removed() {
  const count = useAutomationPrefs(removedCount);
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
