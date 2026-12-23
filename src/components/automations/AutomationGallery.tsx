import { useMemo, type ReactNode } from "react";
import {
  ArrowRight,
  BookOpen,
  Bug,
  CalendarClock,
  CalendarDays,
  FileCheck,
  FlaskConical,
  GitCommitHorizontal,
  KeyRound,
  ListTodo,
  type LucideIcon,
  MessageSquareText,
  PackageCheck,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  SquarePen,
  Unplug,
  X,
} from "lucide-react";
import { removedCount, searchTemplates, templatesOf, type GalleryTab } from "../../lib/automationGallery";
import { automationState, shownAutomations } from "../../lib/automations";
import type { AutomationTemplate, TemplateId } from "../../lib/automationTemplates";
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
import { StateMark, usePlace } from "./parts";

const ICONS: Record<TemplateId, LucideIcon> = {
  reviewCommits: GitCommitHorizontal,
  fixTests: Bug,
  fixTypes: FileCheck,
  missingTests: FlaskConical,
  updateDependencies: PackageCheck,
  updateDocs: BookOpen,
  deadCode: Unplug,
  triageTodos: ListTodo,
  weeklySummary: CalendarDays,
  standup: MessageSquareText,
  changelog: ScrollText,
  auditDependencies: ShieldCheck,
  findSecrets: KeyRound,
  reviewRisks: ShieldAlert,
};

const TABS: { id: GalleryTab; label: string }[] = [
  { id: "bookmarked", label: "Bookmarked" },
  { id: "featured", label: "Featured" },
  { id: "quality", label: "Quality" },
  { id: "maintenance", label: "Maintenance" },
  { id: "reports", label: "Reports" },
  { id: "security", label: "Security" },
];

interface GalleryProps {
  onPick: (template: AutomationTemplate) => void;
}

/**
 * Under the composer: the templates by category, what the user bookmarked, and a search over all the
 * templates and all of the user's automations.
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
      ) : tab === "bookmarked" ? (
        <Bookmarks onPick={onPick} />
      ) : (
        <Templates key={tab} tab={tab} onPick={onPick} />
      )}
      <Removed />
    </section>
  );
}

function Templates({ tab, onPick }: GalleryProps & { tab: GalleryTab }) {
  const marks = useAutomationPrefs();
  const templates = templatesOf(tab, marks);
  if (templates.length === 0) return <p className="gallery-empty text-2">No templates left here</p>;
  return (
    <Grid>
      {templates.map((template) => (
        <TemplateCard key={template.id} template={template} onPick={onPick} />
      ))}
    </Grid>
  );
}

function Bookmarks({ onPick }: GalleryProps) {
  const marks = useAutomationPrefs();
  const list = useAutomationsRead();
  const automations = list?.filter((a) => marks.bookmarkedAutomations.includes(a.id)) ?? [];
  const templates = templatesOf("bookmarked", marks);
  const waiting = list === null && marks.bookmarkedAutomations.length > 0;

  if (!waiting && automations.length + templates.length === 0) {
    return (
      <div className="gallery-empty">
        <p className="text-2">No bookmarks yet</p>
        <p className="text-3">Add one from the 3 dots of an automation or a template.</p>
      </div>
    );
  }
  return (
    <>
      {waiting && <Waiting />}
      {automations.length + templates.length > 0 && (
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

function Results({ query, onPick, onClear }: GalleryProps & { query: string; onClear: () => void }) {
  const marks = useAutomationPrefs();
  const list = useAutomationsRead();
  const place = usePlace();
  const automations = useMemo(() => shownAutomations(list ?? [], "all", query, place), [list, query, place]);
  const templates = searchTemplates(query, marks);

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
            <Skeleton width={16} height={16} round />
            <span className="gallery-name skeleton-line">
              <Skeleton width={width} />
            </span>
            <span className="gallery-about skeleton-line">
              <Skeleton width={width + 60} />
            </span>
            <span className="gallery-foot skeleton-line">
              <Skeleton width={width} />
            </span>
          </div>
        </div>
      ))}
    </Loading>
  );
}

function AutomationCard({ automation }: { automation: Automation }) {
  const openDialog = useAutomations((s) => s.openDialog);
  const place = usePlace();
  const { bookmarked, onContextMenu, more, dialog } = useAutomationMenu(automation);

  return (
    <li className="gallery-card" onContextMenu={onContextMenu}>
      <button type="button" className="gallery-open" aria-haspopup="dialog" onClick={() => openDialog(automation.id)}>
        <StateMark state={automationState(automation)} />
        <span className="gallery-name">{automation.name}</span>
        <span className="gallery-about">
          <span className="gallery-prompt">{automation.prompt}</span>
        </span>
        <span className="gallery-foot">
          <CalendarClock size={13} />
          <span className="truncate">
            {describeSchedule(automation.cron)} · {place(automation)}
          </span>
        </span>
      </button>
      <span className="gallery-corner">
        {bookmarked && <BookmarkMark />}
        {more}
      </span>
      {dialog}
    </li>
  );
}

function TemplateCard({ template, onPick }: GalleryProps & { template: AutomationTemplate }) {
  const { id, name, description, cron, outcome } = template;
  const bookmarked = useAutomationPrefs((s) => s.bookmarkedTemplates.includes(id));
  const toggleBookmark = useAutomationPrefs((s) => s.toggleTemplate);
  const remove = useAutomationPrefs((s) => s.removeTemplate);
  const { onContextMenu, more } = useMoreMenu((pick) => (
    <>
      <MenuItem icon={<SquarePen size={14} />} label="Use template" onSelect={pick(() => onPick(template))} />
      <BookmarkItem on={bookmarked} onSelect={pick(() => toggleBookmark(id))} />
      <MenuSeparator />
      <MenuItem icon={<X size={14} />} label="Remove" onSelect={pick(() => remove(id))} />
    </>
  ));
  const Icon = ICONS[id];

  return (
    <li className="gallery-card" onContextMenu={onContextMenu}>
      <button type="button" className="gallery-open" onClick={() => onPick(template)}>
        <Icon size={16} className="text-2" />
        <span className="gallery-name">{name}</span>
        <span className="gallery-about">{description}</span>
        <span className="gallery-foot">
          <CalendarClock size={13} />
          <span className="truncate">{describeSchedule(cron)}</span>
          <ArrowRight size={12} />
          <span className="gallery-outcome">{outcome}</span>
        </span>
      </button>
      <span className="gallery-corner">
        {bookmarked && <BookmarkMark />}
        {more}
      </span>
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
