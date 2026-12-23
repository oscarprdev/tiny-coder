import { useRef, type HTMLAttributes } from "react";
import { useScrollFade } from "../../lib/useScrollFade";
import { HoverList } from "./HoverList";

interface FadeScrollProps extends HTMLAttributes<HTMLDivElement> {
  /** The scroller's bottom padding, as the CSS has it. */
  padding?: number;
  /** A `HoverList` rather than a plain box. */
  hover?: boolean;
}

/**
 * A scroller that fades at its bottom while there is more below. Use it for one that shows up later
 * than what draws it: `useScrollFade` only follows an element that mounts along with it.
 */
export function FadeScroll({ padding = 0, hover, className, ...rest }: FadeScrollProps) {
  const ref = useRef<HTMLDivElement>(null);
  const more = useScrollFade(ref, padding);
  const Box = hover ? HoverList : "div";
  return <Box ref={ref} className={`${className ?? ""} scroll-fade${more ? " has-more" : ""}`} {...rest} />;
}
