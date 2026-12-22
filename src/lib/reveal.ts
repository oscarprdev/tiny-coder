/** Scrolls a list so a section that just opened is in view, without pushing its title row out. */
export function reveal(section: HTMLElement, scroller: Element) {
  const box = section.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  const hidden = box.bottom - view.bottom;
  if (hidden > 0) scroller.scrollBy({ top: Math.min(hidden, box.top - view.top) });
}
