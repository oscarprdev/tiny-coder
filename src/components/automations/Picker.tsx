import { useCallback, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Menu, useMenuAnchor } from "../ui/Menu";
import { useTooltip } from "../ui/Tooltip";

interface PickerProps {
  /** What it picks, read before the value. */
  label: string;
  /** What is chosen, on the button. */
  value: ReactNode;
  className: string;
  /** Shown on hover, for a value that is an icon or may be cut. */
  tip?: string;
  align?: "start" | "end";
  width: number;
  invalid?: boolean;
  /** It opens a form, which looks after its own keyboard, rather than rows. */
  form?: boolean;
  /** `close` shuts it and gives the button the focus back. */
  children: (close: () => void) => ReactNode;
}

/** A button of the automation composer and its dropdown. The keyboard goes in, and arrows move among its rows. */
export function Picker({ label, value, className, tip, align, width, invalid, form, children }: PickerProps) {
  const id = useId();
  const menu = useMenuAnchor();
  const button = useRef<HTMLButtonElement>(null);
  const { handlers, tooltip } = useTooltip(tip ?? "");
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
      // The menu is at the end of the page: Tab from it would lead away.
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
        {...(tip ? handlers : {})}
        onClick={(e) => (menu.anchor ? menu.close() : menu.openAt(e))}
      >
        <span id={`${id}-value`} className="picker-value">
          {value}
        </span>
      </button>
      {tip && tooltip}
      {menu.anchor && (
        <Menu anchor={menu.anchor} align={align} width={width} className="chat-menu" formLabel={form ? label : undefined} onClose={close}>
          {form ? (
            children(close)
          ) : (
            <div className="picker-rows" ref={enter} onKeyDown={onKeyDown}>
              {children(close)}
            </div>
          )}
        </Menu>
      )}
    </>
  );
}
