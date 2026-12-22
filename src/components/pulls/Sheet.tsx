import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useEscape } from "../../lib/useEscape";
import { useLeave } from "../../lib/useLeave";

/** It closes when its fade ends, or after this if that never comes. */
const CLOSE_MAX_MS = 500;

interface SheetProps {
  /** Names it for screen readers. */
  label: string;
  onClose: () => void;
  /** Gets what closes it, with its fade. */
  children: (close: () => void) => ReactNode;
}

/**
 * A dialog over the pull request's, whose corner stays in sight. Esc or a click outside closes
 * only this one.
 */
export function Sheet({ label, onClose, children }: SheetProps) {
  const [closing, setClosing] = useState(false);
  const overlay = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);

  // A commit's thousands of lines are slow to put back on the page, as `useLeave` does, so it fades
  // while still mounted. The hook is for when the pull request's dialog goes and takes it along.
  useLeave(overlay);
  const close = () => setClosing(true);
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
  useEffect(() => {
    const before = document.activeElement;
    dialog.current?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);

  return createPortal(
    <div
      ref={overlay}
      className={`dialog-overlay sheet-overlay${closing ? " is-closing" : ""}`}
      onAnimationEnd={(e) => {
        if (closing && e.target === e.currentTarget) onClose();
      }}
      onMouseDown={(e) => {
        // The pull request's dialog is its parent in React, and must stay open.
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
