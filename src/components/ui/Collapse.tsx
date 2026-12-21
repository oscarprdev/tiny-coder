import type { ReactNode } from "react";

/** Content that slides open and shut. It stays mounted and `inert` while closed. */
export function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className={`collapse${open ? " is-open" : ""}`} inert={!open}>
      <div className="collapse-inner">{children}</div>
    </div>
  );
}
