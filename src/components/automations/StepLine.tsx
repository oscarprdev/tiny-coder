// Steps one after another, numbered and tied by a line: the link dialog's and a workflow's row's.
import type { LiHTMLAttributes, ReactNode, Ref } from "react";

export function StepLine({ className, children }: { className?: string; children: ReactNode }) {
  return <ol className={`step-line list-section${className ? ` ${className}` : ""}`}>{children}</ol>;
}

interface StepProps extends LiHTMLAttributes<HTMLLIElement> {
  ref?: Ref<HTMLLIElement>;
}

/** Its first child is its mark, which the line goes from and to. */
export function Step({ className, ...rest }: StepProps) {
  return <li className={`step-line-item${className ? ` ${className}` : ""}`} {...rest} />;
}

/** The place of a step, where it has no status to show. */
export function StepNumber({ n }: { n: number }) {
  return (
    <span className="step-number" aria-hidden>
      {n}
    </span>
  );
}
