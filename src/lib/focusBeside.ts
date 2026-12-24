/**
 * For a control that may go away with what it does, as the menu of a card that removes it. Call it
 * while the control is still there, and what it returns once it is done: if the control's card or row
 * went and took the focus along, the focus goes to the next one, else to the one before, else to the
 * picked tab or the search. Only inside an element marked `data-focus-area`. What is on its way out
 * (`useLeave`) counts as gone.
 */
export function focusBeside(from: HTMLElement | null): () => void {
  const area = from?.closest<HTMLElement>("[data-focus-area]");
  if (!from || !area) return () => {};
  const gone = from.closest<HTMLElement>("li") ?? from;
  const isHere = (el: HTMLElement) => el.isConnected && !el.closest(".is-leaving");
  const others = [...area.querySelectorAll<HTMLElement>("li")].filter((item) => item !== gone);
  const isAfter = (item: HTMLElement) => Boolean(gone.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING);
  const near = [...others.filter(isAfter), ...others.filter((item) => !isAfter(item)).reverse()];

  return () => {
    if (isHere(gone) || document.activeElement !== document.body) return;
    const target =
      near.find(isHere)?.querySelector<HTMLElement>("button") ??
      area.querySelector<HTMLElement>(':checked, [aria-selected="true"]') ??
      area.querySelector<HTMLElement>(".search-field input");
    target?.focus({ preventScroll: true });
  };
}
