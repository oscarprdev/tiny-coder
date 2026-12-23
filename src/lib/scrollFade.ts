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
