import { useCallback, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Menu, useMenuAnchor } from "../ui/Menu";

interface SelectFieldProps {
  label: string;
  /** What is chosen, on the button. */
  value: ReactNode;
  width?: number;
  invalid?: boolean;
  /** The menu's rows. `close` shuts it and gives the button the focus back. */
  children: (close: () => void) => ReactNode;
}

/** A field whose choices are a menu. The keyboard goes into it, and arrows move among its rows. */
export function SelectField({ label, value, width = 260, invalid, children }: SelectFieldProps) {
  const id = useId();
  const menu = useMenuAnchor();
  const button = useRef<HTMLButtonElement>(null);
  const close = () => {
    menu.close();
    button.current?.focus();
  };

  // Where the menu has a search of its own, that takes the focus.
  const enter = useCallback((node: HTMLDivElement | null) => {
    if (!node || node.querySelector("input")) return;
    const row = node.querySelector<HTMLElement>(".is-checked") ?? node.querySelector<HTMLElement>('[role="menuitem"]');
    row?.focus({ preventScroll: true });
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Tab") {
      // The menu is at the end of the page: Tab from it would leave the form.
      e.preventDefault();
      return close();
    }
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.target instanceof HTMLInputElement) return;
    e.preventDefault();
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    rows[(at + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
  };

  return (
    <div className="field">
      <span id={`${id}-label`}>{label}</span>
      <button
        ref={button}
        type="button"
        className="select-btn"
        aria-haspopup="menu"
        aria-expanded={menu.anchor !== null}
        aria-labelledby={`${id}-label ${id}-value`}
        aria-invalid={invalid || undefined}
        onClick={(e) => (menu.anchor ? menu.close() : menu.openAt(e))}
      >
        <span id={`${id}-value`} className="select-value">
          {value}
        </span>
        <ChevronDown size={12} className="text-3" />
      </button>
      {menu.anchor && (
        <Menu anchor={menu.anchor} width={width} className="chat-menu" onClose={close}>
          <div className="select-menu" ref={enter} onKeyDown={onKeyDown}>
            {children(close)}
          </div>
        </Menu>
      )}
    </div>
  );
}
