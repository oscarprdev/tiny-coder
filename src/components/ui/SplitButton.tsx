import { Check, ChevronDown } from "lucide-react";
import { Button } from "./Button";
import { Menu, MenuItem, useMenuAnchor } from "./Menu";
import { useTooltip } from "./Tooltip";

export interface SplitOption<T extends string> {
  id: T;
  /** What the button says and does while this one is picked. */
  label: string;
  /** What it means, in the menu. */
  about: string;
}

interface SplitButtonProps<T extends string> {
  options: SplitOption<T>[];
  value: T;
  /** Only picks: the button is what acts. */
  onPick: (id: T) => void;
  onClick: () => void;
  /** Names the caret: "Merge method". */
  menuLabel: string;
  busy?: boolean;
  disabled?: boolean;
  className?: string;
}

/** A button that does one of several things, with a caret at its end that picks which. */
export function SplitButton<T extends string>(props: SplitButtonProps<T>) {
  const { options, value, onPick, onClick, menuLabel, busy = false, disabled = false, className = "btn" } = props;
  const menu = useMenuAnchor();
  const { handlers, tooltip } = useTooltip(menuLabel);
  return (
    <span className="split-btn">
      <Button className={className} busy={busy} disabled={disabled} onClick={onClick}>
        {options.find((option) => option.id === value)?.label}
      </Button>
      <button
        type="button"
        className={`${className} split-caret`}
        aria-label={menuLabel}
        aria-haspopup="menu"
        aria-expanded={menu.anchor !== null}
        disabled={disabled || busy}
        {...handlers}
        onClick={(e) => (menu.anchor ? menu.close() : menu.openAt(e))}
      >
        <ChevronDown size={14} />
      </button>
      {tooltip}
      {menu.anchor && (
        <Menu anchor={menu.anchor} align="end" width={270} className="split-menu" onClose={menu.close}>
          {options.map(({ id, label, about }) => (
            <MenuItem
              key={id}
              icon={id === value && <Check size={14} />}
              label={
                <>
                  {label}
                  <span className="text-2">{about}</span>
                </>
              }
              checked={id === value}
              onSelect={() => {
                menu.close();
                onPick(id);
              }}
            />
          ))}
        </Menu>
      )}
    </span>
  );
}
