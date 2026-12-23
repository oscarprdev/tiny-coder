import { useRef, type HTMLAttributes, type RefObject } from "react";
import { fadeClasses } from "../../lib/scrollFade";
import { useScrollFades } from "../../lib/useScrollFade";
import { HoverList } from "./HoverList";

interface FadeScrollProps extends HTMLAttributes<HTMLDivElement> {
  /** The scroller's bottom padding, as the CSS has it. */
  padding?: number;
  /** The scroller's top padding, as the CSS has it. */
  top?: number;
  /** For an owner that also has to scroll it. */
  scroller?: RefObject<HTMLDivElement | null>;
  /** A `HoverList` rather than a plain box. */
  hover?: boolean;
}

/**
 * A scroller that fades at its top and bottom while there is more that way. Use it for one that shows
 * up later than what draws it: `useScrollFades` only follows an element that mounts along with it.
 */
export function FadeScroll({ padding = 0, top = 0, scroller, hover, className, ...rest }: FadeScrollProps) {
  const own = useRef<HTMLDivElement>(null);
  const ref = scroller ?? own;
  const fades = useScrollFades(ref, padding, { top });
  const Box = hover ? HoverList : "div";
  return <Box ref={ref} className={`${className ?? ""} ${fadeClasses(fades)}`} {...rest} />;
}
