import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useTooltip } from "./Tooltip";

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** What the button does; shown as the tooltip and read by screen readers. */
  label: string;
  /** Keyboard shortcut shown in the tooltip, e.g. "⌘B". */
  shortcut?: string;
  /** CSS selector of an ancestor the tooltip should span, above it (see `useTooltip`). */
  tooltipOver?: string;
  active?: boolean;
  size?: "sm" | "md";
  children: ReactNode;
}

export function IconButton({ label, shortcut, tooltipOver, active, size = "md", className, children, ...rest }: IconButtonProps) {
  const { handlers, tooltip } = useTooltip(label, shortcut, { over: tooltipOver });
  return (
    <>
      <button
        type="button"
        aria-label={label}
        className={`icon-btn icon-btn-${size}${active ? " is-active" : ""}${className ? ` ${className}` : ""}`}
        {...handlers}
        {...rest}
      >
        {children}
      </button>
      {tooltip}
    </>
  );
}
