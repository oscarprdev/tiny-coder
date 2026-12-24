// Automations that run one after another, each with its number, tied by a line.
import type { ReactNode } from "react";
import { Play } from "lucide-react";

export function StepLine({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <ol className="sequence list-section" aria-label={label}>
      {children}
    </ol>
  );
}

/** Its first child is its bubble, which the line goes from and to. */
export function Step({ children }: { children: ReactNode }) {
  return <li className="sequence-step">{children}</li>;
}

/** The place of a linked one, counted from 1. */
export function StepNumber({ n }: { n: number }) {
  return (
    <span className="sequence-number" aria-hidden>
      {n}
    </span>
  );
}

/** Before the first of them: the one they follow. */
export function StepStart() {
  return (
    <span className="sequence-number" aria-hidden>
      <Play size={8} fill="currentColor" />
    </span>
  );
}
