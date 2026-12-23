import { useRef, type HTMLAttributes, type RefObject } from "react";
import { useScrollFades } from "../../lib/useScrollFade";
import { HoverList } from "./HoverList";

interface FadeScrollProps extends HTMLAttributes<HTMLDivElement> {
  /** The scroller's bottom padding, as the CSS has it. */
  padding?: number;
  /** The scroller's top padding. Given, the top fades too while there is more above. */
  top?: number;
  /** For an owner that also has to scroll it. */
  scroller?: RefObject<HTMLDivElement | null>;
  /** A `HoverList` rather than a plain box. */
  hover?: boolean;
}

/**
 * A scroller that fades at its bottom while there is more below. Use it for one that shows up later
 * than what draws it: `useScrollFade` only follows an element that mounts along with it.
 */
export function FadeScroll({ padding = 0, top, scroller, hover, className, ...rest }: FadeScrollProps) {
  const own = useRef<HTMLDivElement>(null);
  const ref = scroller ?? own;
  const { above, below } = useScrollFades(ref, padding, { top });
  const Box = hover ? HoverList : "div";
  const fadeTop = top === undefined ? "" : ` fade-top${above ? " has-above" : ""}`;
  return <Box ref={ref} className={`${className ?? ""} scroll-fade${fadeTop}${below ? " has-more" : ""}`} {...rest} />;
}
