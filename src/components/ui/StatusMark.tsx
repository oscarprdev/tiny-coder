import { Check, Ellipsis, GitMerge, Minus, X, type LucideIcon } from "lucide-react";
import { Spinner } from "./Spinner";

/** What a status means, which gives it its colour: green, red, amber, purple, or none. */
export type Tone = "good" | "bad" | "wait" | "merged" | "none";

const ICON: Record<Tone, LucideIcon> = { good: Check, bad: X, wait: Ellipsis, merged: GitMerge, none: Minus };

export interface Status {
  tone: Tone;
  /** What it says. */
  label: string;
  /** Another icon than the tone's own. */
  icon?: LucideIcon;
  /** It is happening now, so it turns. */
  running?: boolean;
}

interface StatusMarkProps extends Omit<Status, "label"> {
  size?: number;
  /** For a mark with no text beside it. */
  label?: string;
}

/** A status as a filled circle. With its text in a pill, give that `status-chip is-<tone>`. */
export function StatusMark({ tone, icon, running = false, size = 16, label }: StatusMarkProps) {
  const Icon = icon ?? ICON[tone];
  return (
    <span
      className={`status-mark is-${tone}${running ? " is-running" : ""}`}
      style={{ width: size, height: size }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      title={label}
    >
      {running ? <Spinner size={size - 2} /> : <Icon size={Math.round(size * 0.64)} strokeWidth={size < 24 ? 3 : 2.5} />}
    </span>
  );
}
