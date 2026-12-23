import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Spinner } from "./Spinner";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** What it started is still running: it shows a spinner and can't be pressed again. */
  busy?: boolean;
  /** Before the label; the spinner takes its place. */
  icon?: ReactNode;
}

/** A button with a label that starts something which takes a while. `className` gives its look. */
export function Button({ busy = false, icon, disabled, className = "btn", onClick, children, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      className={className}
      // Not while it is busy: that would take the focus away.
      disabled={disabled && !busy}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      // Enter in a field of its form is a click here too, which would send the form.
      onClick={(e) => (busy ? e.preventDefault() : onClick?.(e))}
      {...rest}
    >
      {busy ? <Spinner size={13} /> : icon}
      {children}
    </button>
  );
}
