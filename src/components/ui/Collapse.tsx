import { useState, type ReactNode } from "react";

/**
 * Content that slides open and shut. It mounts the first time it opens, so a long history of
 * closed folds costs nothing, then stays mounted and `inert` while closed.
 */
export function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  const [seen, setSeen] = useState(open);
  if (open && !seen) setSeen(true);
  return (
    <div className={`collapse${open ? " is-open" : ""}`} inert={!open}>
      <div className="collapse-inner">{seen && children}</div>
    </div>
  );
}
