import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Spinner } from "./Spinner";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** What it started is still running: it shows a spinner and can't be pressed again. */
  busy?: boolean;
  /** Before the label; the spinner takes its place. */
  icon?: ReactNode;
}

/** A button with a label that starts something which takes a while. `className` gives its look. */
export function Button({ busy = false, icon, disabled, className = "btn", children, ...rest }: ButtonProps) {
  return (
    <button type="button" className={className} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy ? <Spinner size={13} /> : icon}
      {children}
    </button>
  );
}
