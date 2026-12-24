import { useCallback, useId, useRef, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Menu, useMenuAnchor } from "../ui/Menu";
import { useTooltip } from "../ui/Tooltip";

interface PickerProps {
  /** What it picks, read before the value. */
  label: string;
  icon?: ReactNode;
  /** What is chosen, on the button. Its tooltip while it is cut or folded away; without one, `label` is. */
  value?: string;
  /** What is chosen past `value`: how many more, which shows after it, and all of them, its tooltip. */
  more?: { count: string; all: string };
  /** The tooltip, when it is neither of them. */
  tip?: string;
  /** What it picks is on its way: it can't be opened, but keeps the focus. */
  busy?: boolean;
  /** Ends in a caret. */
  caret?: boolean;
  className: string;
  align?: "start" | "end";
  width: number;
  invalid?: boolean;
  /** It opens a form, which looks after its own keyboard, rather than rows. */
  form?: boolean;
  /** The most the height of a form gets to, when it changes (see `Menu`). */
  tallest?: number;
  /** `close` shuts it and gives the button the focus back. */
  children: (close: () => void) => ReactNode;
}

/** Whether the button doesn't show the whole of what is chosen. */
function isCut(button: HTMLElement): boolean {
  const name = button.querySelector(".picker-label");
  return !name || name.scrollWidth > name.clientWidth;
}

/** A button of the automation composer and its dropdown. The keyboard goes in, and arrows move among its rows. */
export function Picker({ label, icon, value, more, tip, busy, caret, className, align, width, invalid, form, tallest, children }: PickerProps) {
  const id = useId();
  const menu = useMenuAnchor();
  const button = useRef<HTMLButtonElement>(null);
  const { handlers, tooltip } = useTooltip(tip ?? more?.all ?? value ?? label);
  const close = () => {
    menu.close();
    button.current?.focus();
  };

  return (
    <>
      <button
        ref={button}
        id={id}
        type="button"
        className={`${className}${menu.anchor ? " is-open" : ""}${invalid ? " is-invalid" : ""}`}
        aria-label={label}
        aria-labelledby={`${id} ${id}-value`}
        aria-haspopup={form ? "dialog" : "menu"}
        aria-expanded={menu.anchor !== null}
        aria-busy={busy || undefined}
        aria-disabled={busy || undefined}
        {...handlers}
        onPointerEnter={(e: PointerEvent<HTMLButtonElement>) => (more || isCut(e.currentTarget)) && handlers.onPointerEnter(e)}
        onFocus={(e: FocusEvent<HTMLButtonElement>) => (more || isCut(e.currentTarget)) && handlers.onFocus(e)}
        onClick={(e) => {
          if (menu.anchor) menu.close();
          else if (!busy) menu.openAt(e);
        }}
      >
        <span id={`${id}-value`} className="picker-value">
          {icon}
          {value !== undefined && <span className="picker-label truncate">{value}</span>}
          {more && <span className="picker-more">{more.count}</span>}
          {caret && <ChevronDown size={12} className="picker-caret text-3" />}
        </span>
      </button>
      {tooltip}
      {menu.anchor && (
        <Menu
          anchor={menu.anchor}
          align={align}
          width={width}
          className="chat-menu"
          formLabel={form ? label : undefined}
          tallest={tallest}
          onClose={close}
        >
          {form ? (
            children(close)
          ) : (
            <PickerRows onClose={close}>{children(close)}</PickerRows>
          )}
        </Menu>
      )}
    </>
  );
}

/** The rows of a menu that takes the keyboard: it goes to the picked one, arrows move and Tab leaves. */
export function PickerRows({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  // Where the menu has a search of its own, that takes the focus.
  const enter = useCallback((node: HTMLDivElement | null) => {
    if (!node || node.querySelector("input")) return;
    const row = node.querySelector<HTMLElement>(".is-checked") ?? node.querySelector<HTMLElement>('[role="menuitem"]');
    row?.focus({ preventScroll: true });
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Tab") {
      // The menu is at the end of the page: Tab from it would lead away.
      e.preventDefault();
      return onClose();
    }
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.target instanceof HTMLInputElement) return;
    e.preventDefault();
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    rows[(at + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
  };

  return (
    <div className="picker-rows" ref={enter} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}
