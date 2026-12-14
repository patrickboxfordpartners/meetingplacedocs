/**
 * Pre-export confirmation shown when the pages about to be exported include
 * visual replacement (cover) text. The brief requires the not-redaction
 * warning at export time, not only while editing.
 */
import { useEffect } from 'react';
import CoverWarning from './CoverWarning';

interface Props {
  /** What the user is about to do, e.g. "extract 2 pages" */
  label: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmExportDialog({ label, onConfirm, onCancel }: Props) {
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [onCancel]);

  return (
    <div className="sign-overlay">
      <div
        className="sign-modal limits-modal"
        role="alertdialog"
        aria-modal="true"
        aria-label="Visual replacement warning"
      >
        <header className="sign-modal-header">
          <div>
            <h2>Visual replacement included</h2>
            <p className="sign-modal-sub">Before you {label}</p>
          </div>
          <button className="icon-close" onClick={onCancel} aria-label="Cancel export" title="Cancel">
            ✕
          </button>
        </header>

        <div className="sign-modal-body limits-body">
          <CoverWarning />
          <p className="side-hint">
            If the covered information must be gone, do not export — true redaction is a separate
            future capability, not something covering can provide.
          </p>
        </div>

        <footer className="sign-modal-footer">
          <span className="spacer" />
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn primary" onClick={onConfirm}>
            Export anyway
          </button>
        </footer>
      </div>
    </div>
  );
}
