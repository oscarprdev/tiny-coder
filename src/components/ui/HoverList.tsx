import type { HTMLAttributes, Ref } from "react";

interface HoverListProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
}

/**
 * A list whose hover highlight is one element that glides between rows.
 * Rows get the `hover-item` class; on hover a row becomes the CSS anchor the
 * pill is positioned against, so moving the pointer animates the pill.
 */
export function HoverList({ className, children, ref, ...rest }: HoverListProps) {
  return (
    <div ref={ref} className={`hover-list${className ? ` ${className}` : ""}`} {...rest}>
      {children}
      <span className="hover-pill" aria-hidden />
    </div>
  );
}
