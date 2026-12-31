import { useEffect, type ReactNode } from "react";
import "./ui.css";

export interface DetailModalProps {
  title: string;
  subtitle?: string;
  onClose: () => void;
  headerActions?: ReactNode;
  children: ReactNode;
  testId?: string;
}

/** Minimal terminal modal dialog. Closes on Escape or backdrop click without leaking Escape to the window manager. */
export function DetailModal({
  title,
  subtitle,
  onClose,
  headerActions,
  children,
  testId,
}: DetailModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div
      className="ui-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="ui-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid={testId}
      >
        <div className="ui-modal__head">
          <div>
            <h2 className="ui-modal__title">{title}</h2>
            {subtitle && <p className="ui-modal__sub">{subtitle}</p>}
          </div>
          <div className="ui-modal__actions">
            {headerActions}
            <button type="button" className="ui-button" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
        <div className="ui-modal__body">{children}</div>
      </div>
    </div>
  );
}
