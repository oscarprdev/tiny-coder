import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";
import { searchPages } from "../../lib/settingsSearch";
import { useDialogFocus } from "../../lib/useDialogFocus";
import { useEscape } from "../../lib/useEscape";
import { useLeave } from "../../lib/useLeave";
import { fadeClasses } from "../../lib/scrollFade";
import { useScrollFades } from "../../lib/useScrollFade";
import { type SettingsSection, useUi } from "../../store/ui";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { SearchField } from "../ui/SearchField";
import { NAV, PAGES, SEARCHABLE } from "./nav";

/** ⌘,: profile, preferences and what the app connects to. */
export function SettingsDialog() {
  const section = useUi((s) => s.settings);
  if (!section) return null;
  return <Dialog section={section} />;
}

function Dialog({ section }: { section: SettingsSection }) {
  const close = useUi((s) => s.closeSettings);
  const [query, setQuery] = useState("");
  const overlay = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const { page: Page } = PAGES[section];

  const clear = () => {
    setQuery("");
    field.current?.focus();
  };

  useEscape(() => (query ? clear() : close()));
  useLeave(overlay);
  useDialogFocus(dialog, ".search-field input", field);

  return (
    <div
      ref={overlay}
      className="settings-overlay"
      onMouseDown={(e) => {
        // The press would then take the focus from what closing gives it back to.
        e.preventDefault();
        close();
      }}
    >
      <div
        ref={dialog}
        className="settings"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <Nav section={section} query={query} field={field} onSearch={setQuery} onClear={clear} />
        <div className="settings-main">
          <div className="settings-close">
            <IconButton label="Close settings" shortcut="Esc" onClick={close}>
              <X size={16} />
            </IconButton>
          </div>
          {/* Only the page scrolls, each from its top. */}
          <Body key={section}>
            <Page />
          </Body>
        </div>
      </div>
    </div>
  );
}

function Body({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // The page's bottom padding is not content left to see.
  const { above, below } = useScrollFades(ref, 28, { top: 0 });
  // No `.fade-top`: the mask would take the sticky title along, so the title casts the fade itself.
  return (
    <div ref={ref} className={`settings-body scroll-fade${above ? " has-above" : ""}${below ? " has-more" : ""}`}>
      {children}
    </div>
  );
}

interface NavProps {
  /** The page that shows. */
  section: SettingsSection;
  query: string;
  field: RefObject<HTMLInputElement | null>;
  onSearch: (query: string) => void;
  onClear: () => void;
}

/** The pages in their groups, or the ones the search finds. The arrows go from the field to the rows and along them. */
function Nav({ section, query, field, onSearch, onClear }: NavProps) {
  const select = useUi((s) => s.setSettingsSection);
  const list = useRef<HTMLDivElement>(null);
  const fades = useScrollFades(list, 16, { top: 4 });
  const searching = query.trim() !== "";
  const hits = searchPages(SEARCHABLE, query);
  const empty = hits.length === 0;
  // Tab stops once in the list: at the page that shows, else at the first one.
  const stop = hits.some((hit) => hit.page.id === section) ? section : hits[0]?.page.id;

  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>(".settings-nav-item") ?? [])];
  const current = () => list.current?.querySelector<HTMLElement>('[aria-current="page"]');
  // The open page may be further down than the list shows.
  useEffect(() => {
    // Braces: some engines return a promise here, which React would take for a cleanup.
    current()?.scrollIntoView({ block: "nearest" });
  }, []);
  /** Moved by a key: after a press, WebKit draws the ring only when it is asked to. */
  const moveTo = (el: HTMLElement | null | undefined) => el?.focus({ focusVisible: true });

  const onFieldKey = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const [first] = hits;
    if (e.key === "ArrowDown") moveTo((!searching && current()) || rows()[0]);
    else if (e.key === "Enter" && searching && first) select(first.page.id);
    else return;
    e.preventDefault();
  };

  const onRowKey = (e: KeyboardEvent) => {
    const all = rows();
    const at = all.findIndex((row) => row === e.target);
    if (e.key === "ArrowDown") moveTo(all[at + 1]);
    else if (e.key === "ArrowUp") moveTo(all[at - 1] ?? field.current);
    else if (e.key === "Home") moveTo(all[0]);
    else if (e.key === "End") moveTo(all[all.length - 1]);
    else return;
    e.preventDefault();
  };

  const row = (id: SettingsSection, hint: string | null = null) => (
    <button
      key={id}
      type="button"
      className={`settings-nav-item hover-item${section === id ? " is-active" : ""}`}
      aria-current={section === id ? "page" : undefined}
      tabIndex={stop === id ? 0 : -1}
      onClick={(e) => {
        // WebKit leaves a pressed button without the focus, and the arrows go on from it.
        e.currentTarget.focus();
        select(id);
      }}
    >
      {PAGES[id].icon}
      <span className="settings-nav-text">
        <span>{PAGES[id].label}</span>
        {hint && <span className="settings-nav-hint">{hint}</span>}
      </span>
    </button>
  );

  return (
    <nav className="settings-nav" aria-label="Settings">
      <div className="settings-title">Settings</div>
      <SearchField ref={field} value={query} label="Search settings" placeholder="Search" onChange={onSearch} onKeyDown={onFieldKey} />
      {/* Stays with no results, so the fade keeps following it. */}
      <HoverList
        ref={list}
        className={`settings-menu ${fadeClasses(fades)}`}
        hidden={empty}
        onKeyDown={onRowKey}
      >
        {searching ? (
          <div className="list-section" role="group" aria-label="Results">
            {hits.map(({ page, hint }) => row(page.id, hint))}
          </div>
        ) : (
          NAV.map(({ label, untitled, pages }) => (
            <div key={label} className="list-section" role="group" aria-label={label}>
              {!untitled && (
                <div className="settings-nav-heading" aria-hidden>
                  {label}
                </div>
              )}
              {pages.map((id) => row(id))}
            </div>
          ))
        )}
      </HoverList>
      <div className="settings-nav-empty">
        {/* Always there, or screen readers would miss what it comes to say. */}
        <span role="status">{empty && `No results for “${query.trim()}”`}</span>
        {empty && (
          <button type="button" className="btn btn-sm" onClick={onClear}>
            Clear
          </button>
        )}
      </div>
    </nav>
  );
}
