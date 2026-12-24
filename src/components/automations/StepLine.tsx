// Steps one after another, numbered and tied by a line: the link dialog's and a workflow's row's.
import type { ReactNode } from "react";

export function StepLine({ children }: { children: ReactNode }) {
  return <ol className="step-line list-section">{children}</ol>;
}

/** Its first child is its mark, which the line goes from and to. */
export function Step({ children }: { children: ReactNode }) {
  return <li className="step-line-item">{children}</li>;
}

/** The place of a step, where it has no status to show. */
export function StepNumber({ n }: { n: number }) {
  return (
    <span className="step-number" aria-hidden>
      {n}
    </span>
  );
}
