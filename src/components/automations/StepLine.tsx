// The steps of the link dialog, one after another, numbered and tied by a line.
import type { ReactNode } from "react";

export function StepLine({ children }: { children: ReactNode }) {
  return <ol className="sequence list-section">{children}</ol>;
}

/** Its first child is its number, which the line goes from and to. */
export function Step({ children }: { children: ReactNode }) {
  return <li className="sequence-step">{children}</li>;
}

/** The place of a step. */
export function StepNumber({ n }: { n: number }) {
  return (
    <span className="sequence-number" aria-hidden>
      {n}
    </span>
  );
}
