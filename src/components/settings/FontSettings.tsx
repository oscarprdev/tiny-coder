import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown } from "lucide-react";
import { defaultLabel, type FontRole, fontRows, quoteFamily } from "../../lib/fonts";
import { useFonts } from "../../store/fonts";
import { Menu, useMenuAnchor, type MenuAnchor } from "../ui/Menu";
import { Loading, SkeletonText } from "../ui/Skeleton";
import { SettingList, SettingRow } from "./parts";

const ROLES: { id: FontRole; label: string; hint: string }[] = [
  { id: "interface", label: "Interface", hint: "Menus and text" },
  { id: "code", label: "Code", hint: "Files, diffs and commands" },
  { id: "terminal", label: "Terminal", hint: "Shells" },
];

export function FontSettings() {
  const loadInstalled = useFonts((s) => s.loadInstalled);
  // Read before a picker opens, so it has its list at once.
  useEffect(() => void loadInstalled(), [loadInstalled]);

  return (
    <SettingList>
      {ROLES.map(({ id, label, hint }) => (
        <SettingRow key={id} label={label} hint={hint}>
          {(hintId) => <FontButton role={id} label={label} describedBy={hintId} />}
        </SettingRow>
      ))}
    </SettingList>
  );
}

interface FontButtonProps {
  role: FontRole;
  label: string;
  /** The id of the row's hint. */
  describedBy: string | undefined;
}

function FontButton({ role, label, describedBy }: FontButtonProps) {
  const chosen = useFonts((s) => s.overrides[role]);
  const missing = useFonts((s) => Boolean(chosen && s.installed && !s.installed.some((f) => f.name === chosen)));
  const name = chosen ?? defaultLabel(role);
  const menu = useMenuAnchor();
  const button = useRef<HTMLButtonElement>(null);
  const close = () => {
    menu.close();
    button.current?.focus();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className="btn font-button"
        aria-label={`${label} font, ${name}${missing ? ", not installed" : ""}`}
        aria-describedby={describedBy}
        aria-haspopup="listbox"
        aria-expanded={menu.anchor !== null}
        onClick={(e) => menu.openAt(e)}
      >
        <span className="truncate" title={name}>
          {name}
        </span>
        {missing && <span className="text-2">Not installed</span>}
        <ChevronDown size={14} className="text-3" />
      </button>
      {menu.anchor && <FontMenu anchor={menu.anchor} role={role} onClose={close} />}
    </>
  );
}

interface FontMenuProps {
  anchor: MenuAnchor;
  role: FontRole;
  /** Closes and gives the focus back to the button; a press outside then takes it where it lands. */
  onClose: () => void;
}

/** A searchable list of the installed families. Its height is fixed, so it never has to move. */
function FontMenu({ anchor, role, onClose }: FontMenuProps) {
  const installed = useFonts((s) => s.installed);
  const error = useFonts((s) => s.error);
  const chosen = useFonts((s) => s.overrides[role] ?? null);
  const setFont = useFonts((s) => s.setFont);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const rows = installed ? fontRows(installed, role, query) : [];

  const reveal = (index: number) => {
    const view = list.current;
    const row = view?.children[index] as HTMLElement | undefined;
    if (!view || !row) return;
    if (row.offsetTop < view.scrollTop) view.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > view.scrollTop + view.clientHeight) {
      view.scrollTop = row.offsetTop + row.offsetHeight - view.clientHeight;
    }
  };

  // Opens on the current choice, in the middle of the list.
  const read = installed !== null;
  useLayoutEffect(() => {
    const index = Math.max(0, rows.indexOf(chosen));
    setActive(index);
    const view = list.current;
    const row = view?.children[index] as HTMLElement | undefined;
    if (view && row) view.scrollTop = row.offsetTop - view.clientHeight / 2;
  }, [read]);

  const move = (index: number) => {
    const next = Math.min(Math.max(index, 0), rows.length - 1);
    setActive(next);
    reveal(next);
  };

  const pick = (name: string | null) => {
    setFont(role, name);
    onClose();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown") move(active + 1);
    else if (e.key === "ArrowUp") move(active - 1);
    else if (e.key === "PageDown") move(active + 8);
    else if (e.key === "PageUp") move(active - 8);
    else if (e.key === "Enter") {
      const row = rows[active];
      if (row !== undefined) pick(row);
    } else if (e.key === "Tab") onClose();
    else return;
    e.preventDefault();
  };

  return (
    <Menu anchor={anchor} align="end" width={280} onClose={onClose}>
      <div className="menu-input">
        <input
          autoFocus
          value={query}
          placeholder="Search fonts"
          aria-label="Search fonts"
          role="combobox"
          aria-expanded
          aria-controls={id}
          aria-activedescendant={rows.length > 0 ? `${id}-${active}` : undefined}
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            if (list.current) list.current.scrollTop = 0;
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      <div ref={list} id={id} className="list-section font-list" role="listbox">
        {rows.map((name, index) => (
          <button
            key={name ?? ""}
            id={`${id}-${index}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={name === chosen}
            className={`menu-item${index === active ? " is-active" : ""}${name === chosen ? " is-checked" : ""}`}
            onMouseMove={() => index !== active && setActive(index)}
            onClick={() => pick(name)}
          >
            <span className="menu-item-icon">{name === chosen && <Check size={14} />}</span>
            <span className="menu-item-label">{name ?? defaultLabel(role)}</span>
            {name && (
              <span className="font-sample" style={{ fontFamily: `${quoteFamily(name)}, var(--font)` }} aria-hidden>
                {role === "interface" ? "Ag" : "0O 1l"}
              </span>
            )}
          </button>
        ))}
        {!installed && !error && (
          <Loading label="Loading fonts" className="menu-skeleton">
            <SkeletonText widths={["55%", "70%", "45%", "60%"]} line={28} />
          </Loading>
        )}
        {(installed || error) && rows.length === 0 && <div className="menu-empty">{error ?? "No match"}</div>}
      </div>
    </Menu>
  );
}
