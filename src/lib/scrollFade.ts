/**
 * Whether content is left to scroll to below the view. The scroller's bottom padding is not
 * content, and half a pixel of rounding is not either.
 */
export function hasMoreBelow(el: { scrollTop: number; clientHeight: number; scrollHeight: number }, padding = 0) {
  return el.scrollHeight - el.clientHeight - el.scrollTop > padding + 1;
}

/** Whether content has gone past the top of the view. The scroller's top padding is not content either. */
export function hasMoreAbove(el: { scrollTop: number }, padding = 0) {
  return el.scrollTop > padding + 1;
}

/** Whether a box in a scroller starts above the view, given where each is on screen. */
export function hasPassedTop(box: { top: number }, viewTop: number) {
  return hasMoreAbove({ scrollTop: viewTop - box.top });
}

/** The classes of a scroller that fades at each end it goes on past. */
export function fadeClasses({ above, below }: { above: boolean; below: boolean }) {
  return `scroll-fade fade-top${above ? " has-above" : ""}${below ? " has-more" : ""}`;
}
