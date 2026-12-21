import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface ConfirmDialogProps {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  /** Styles the confirm button as destructive and focuses Cancel. */
  danger?: boolean;
  busy?: boolean;
  /** Blocks confirming, e.g. while a required field is empty. */
  confirmDisabled?: boolean;
  /** A field between the text and the buttons. It takes focus, so the buttons do not. */
  children?: ReactNode;
  onConfirm: () => void;
  onClose: () => void;
}

/** A small modal that asks before something that cannot be undone. */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  danger,
  busy,
  confirmDisabled,
  children,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div className="dialog-overlay" onClick={onClose}>
      <div className="dialog" role="alertdialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        <p className="dialog-body">{body}</p>
        {children}
        <div className="dialog-actions">
          <button type="button" className="btn" autoFocus={danger && !children} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={`btn btn-primary${danger ? " btn-danger" : ""}`}
            autoFocus={!danger && !children}
            disabled={busy || confirmDisabled}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
