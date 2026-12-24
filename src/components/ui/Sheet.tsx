import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDialogFocus } from "../../lib/useDialogFocus";
import { useEscape } from "../../lib/useEscape";
import { useLeave } from "../../lib/useLeave";
import { useAutomations } from "../../store/automations";
import { useBots } from "../../store/bots";
import { usePullDialog } from "../../store/pullDialog";
import { useUi } from "../../store/ui";

/** It closes when its fade ends, or after this if that never comes. */
const CLOSE_MAX_MS = 500;

interface SheetProps {
  /** Names it for screen readers. */
  label: string;
  onClose: () => void;
  /** The first dialog, never over another. Any other sheet finds what it lies over by itself. */
  first?: boolean;
  /** Gets what closes it, with its fade. */
  children: (close: () => void) => ReactNode;
}

/** What the overlay adds for the dialog open under it, the one on top first. */
function underClass(): string {
  if (useUi.getState().settings !== null) return " is-over-settings";
  if (usePullDialog.getState().open !== null) return "";
  const { open, template } = useAutomations.getState();
  if (open === null && template === null && useBots.getState().form === null) return " is-alone";
  // A bot's form is the same size. The automation's is a sheet too: with another over it already, this one is the third.
  const isThird = document.querySelectorAll(".sheet-overlay:not(.is-closing, .is-leaving)").length > 1;
  return ` is-over-automation${isThird ? " is-third" : ""}`;
}

/**
 * What shows more over an open dialog: a second one, moved so the corner of the first stays in
 * sight. With none open it is on its own, centred. Esc or a click outside closes only this one, and
 * Tab stays inside it.
 */
export function Sheet({ label, onClose, first = false, children }: SheetProps) {
  // As it was when it opened: Settings opened later lies on top.
  const [under] = useState(() => (first ? " is-alone" : underClass()));
  const [closing, setClosing] = useState(false);
  const overlay = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);

  // A commit's thousands of lines are slow to put back on the page, as `useLeave` does, so it fades
  // while still mounted. The hook is for when the dialog under it goes and takes it along.
  useLeave(overlay);
  // The same one on every render, as what it holds may close it from an effect.
  const close = useCallback(() => setClosing(true), []);
  useEscape(close, !closing);
  const closed = useRef(onClose);
  useEffect(() => {
    closed.current = onClose;
  });
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => closed.current(), CLOSE_MAX_MS);
    return () => window.clearTimeout(timer);
  }, [closing]);
  useDialogFocus(dialog);

  return createPortal(
    <div
      ref={overlay}
      className={`dialog-overlay sheet-overlay${under}${closing ? " is-closing" : ""}`}
      onAnimationEnd={(e) => {
        if (closing && e.target === e.currentTarget) onClose();
      }}
      onMouseDown={(e) => {
        // The dialog under it is its parent in React, and must stay open.
        e.stopPropagation();
        if (e.target === e.currentTarget) close();
      }}
    >
      <div ref={dialog} className="dialog sheet-dialog" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
        {children(close)}
      </div>
    </div>,
    document.body,
  );
}
