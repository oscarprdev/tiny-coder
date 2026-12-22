import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useEscape } from "../../lib/useEscape";
import { useLeave } from "../../lib/useLeave";
import { Button } from "./Button";

interface ConfirmDialogProps {
  title: string;
  body?: ReactNode;
  confirmLabel: string;
  /** Room for a form with more than a field or two. It scrolls between the title and the buttons. */
  wide?: boolean;
  /** Styles the confirm button as destructive and focuses Cancel. */
  danger?: boolean;
  /** Confirmed and still running: the confirm button shows a spinner. */
  busy?: boolean;
  /** Blocks confirming, e.g. while a required field is empty. */
  confirmDisabled?: boolean;
  /** A field between the text and the buttons. It takes focus, so the buttons do not. */
  children?: ReactNode;
  /** A setting that changes what confirming does, at the other end of the buttons' row. */
  footer?: ReactNode;
  onConfirm: () => void;
  onClose: () => void;
}

/** A small modal that asks before something that cannot be undone. */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  wide,
  danger,
  busy,
  confirmDisabled,
  children,
  footer,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const overlay = useRef<HTMLDivElement>(null);
  useLeave(overlay);
  useEscape(onClose);

  return createPortal(
    // On press, not on click: selecting text and letting go outside the dialog is a click on the overlay.
    <div
      ref={overlay}
      className="dialog-overlay"
      onMouseDown={(e) => {
        // A dialog opened from another one is its child in React, which would close too.
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className={`dialog${wide ? " is-wide" : ""}`} role="alertdialog" aria-modal="true" aria-label={title}>
        <h3>{title}</h3>
        {body && <p className="dialog-body">{body}</p>}
        {wide ? <div className="dialog-scroll">{children}</div> : children}
        <div className="dialog-actions">
          {footer}
          <button type="button" className="btn" autoFocus={danger && !children} onClick={onClose}>
            Cancel
          </button>
          <Button
            className={`btn btn-primary${danger ? " btn-danger" : ""}`}
            autoFocus={!danger && !children}
            busy={busy}
            disabled={confirmDisabled}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
