import type { ReactNode } from "react";

interface SkeletonProps {
  width: number | string;
  height?: number;
  /** Fully round, for avatars, icons and pills. */
  round?: boolean;
}

/** A bar where something will show. */
export function Skeleton({ width, height = 10, round }: SkeletonProps) {
  return <span className={`skeleton${round ? " is-round" : ""}`} style={{ width, height }} aria-hidden />;
}

/** Lines of text to come: each row is as tall as a line of it, the bar inside is shorter. */
export function SkeletonText({ widths, line = 20 }: { widths: string[]; line?: number }) {
  return widths.map((width) => (
    <span key={width} className="skeleton-line" style={{ height: line }} aria-hidden>
      <Skeleton width={width} />
    </span>
  ));
}

/** Says to screen readers that the skeletons inside stand for something being read. */
export function Loading({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className={className} role="status" aria-busy="true" aria-label={label}>
      {children}
    </div>
  );
}
