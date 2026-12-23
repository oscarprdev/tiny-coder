import { useEffect, useState, type RefObject } from "react";
import { focusBeside } from "./focusBeside";
import { comboFromEvent } from "./shortcuts";

const STOPS = "a[href], button, input, select, textarea, [tabindex]";

/** What Tab stops at inside an element. A group of radios is one stop: the chosen one. */
function tabStops(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(STOPS)].filter(
    (el) => el.tabIndex >= 0 && !el.matches(':disabled, [type="radio"]:not(:checked)') && el.getClientRects().length > 0,
  );
}

/** A menu is on the body, not inside the dialog it opened from. */
const inMenu = (el: Element | null) => Boolean(el?.closest(".menu"));

/**
 * The control focused or pressed last, so the one that opens a dialog: WebKit does not focus a
 * button that is pressed, only the dialog around it. A menu's items go away with it, so for a dialog
 * they open it is what opened the menu.
 */
let used: HTMLElement | null = null;
const remember = (el: HTMLElement | null) => {
  if (el && !inMenu(el) && !el.matches('[role$="dialog"]')) used = el;
};
window.addEventListener("pointerdown", (e) => remember((e.target as Element).closest<HTMLElement>(STOPS)), true);
window.addEventListener("focusin", (e) => remember(e.target as HTMLElement), true);

/** What the open dialogs do with a key, the last one opened on top: only that one gets it. */
const layers: ((e: KeyboardEvent) => void)[] = [];
window.addEventListener("keydown", (e) => layers[layers.length - 1]?.(e));

/**
 * The keyboard focus of a modal dialog. It starts on the dialog's `autoFocus`, else on `first`, a
 * selector, else on the dialog itself. While no other dialog is over it, Tab goes round inside and
 * ⌘F goes to the `find` field. Closing gives the focus back to the control that opened it, or to what
 * is beside it when it is gone (`focusBeside`).
 * The dialog needs `tabIndex={-1}`, so pressing its background does not lose the focus.
 */
export function useDialogFocus(
  dialog: RefObject<HTMLElement | null>,
  first?: string,
  find?: RefObject<HTMLInputElement | null>,
) {
  const [opener] = useState(() => used);
  const [toBeside] = useState(() => focusBeside(used));

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (!el.contains(document.activeElement)) ((first && el.querySelector<HTMLElement>(first)) || el).focus();

    const onKey = (e: KeyboardEvent) => {
      const at = document.activeElement;
      // Something else over the dialog has the keyboard. On the body, the focus was lost here.
      if (at !== document.body && !el.contains(at) && !inMenu(at)) return;
      if (find?.current && !inMenu(at) && comboFromEvent(e) === "meta+f") {
        e.preventDefault();
        find.current.focus();
        find.current.select();
        return;
      }
      if (e.key !== "Tab" || e.defaultPrevented) return;
      const stops = tabStops(el);
      const [start, end] = [stops[0], stops[stops.length - 1]];
      const [edge, other] = e.shiftKey ? [start, end] : [end, start];
      // After a press, WebKit draws the ring only when it is asked to.
      const goRound = () => other?.focus({ focusVisible: true });
      if (at === edge) {
        e.preventDefault();
        goRound();
        return;
      }
      // The browser moves it, from the last press when nothing has the focus: that can lead out.
      window.setTimeout(() => {
        const now = document.activeElement;
        if (!el.contains(now) && !inMenu(now)) goRound();
      });
    };
    layers.push(onKey);

    return () => {
      layers.splice(layers.indexOf(onKey), 1);
      // Unless what closed the dialog took the focus, as the search does.
      if (document.activeElement === document.body) opener?.focus();
      toBeside();
    };
  }, [dialog, first, find, opener, toBeside]);
}
