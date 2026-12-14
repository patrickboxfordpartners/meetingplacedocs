/**
 * Shows the result of verifying the digital signatures embedded in one
 * loaded source document. Verification runs when the dialog opens and is
 * integrity-only: it proves the signed content has not changed, but the
 * browser has no trust store, so signer identity is reported, never
 * confirmed.
 */
import { useEffect, useState } from 'react';
import { verifySignatures, type SignatureVerification } from '../lib/verify';

interface Props {
  sourceName: string;
  bytes: Uint8Array;
  onClose: () => void;
}

type State =
  | { kind: 'loading' }
  | { kind: 'done'; results: SignatureVerification[] }
  | { kind: 'failed'; message: string };

function formatDate(iso: string | null): string {
  if (!iso) return 'unknown';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'unknown' : d.toLocaleString();
}

function statusOf(sig: SignatureVerification): { cls: string; label: string } {
  if (sig.intact && sig.coversWholeDocument) return { cls: 'sig-ok', label: 'Intact' };
  if (sig.intact) return { cls: 'sig-warn', label: 'Intact, but newer content follows' };
  return { cls: 'sig-bad', label: 'Changed after signing' };
}

export default function SignaturesDialog({ sourceName, bytes, onClose }: Props) {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    verifySignatures(bytes)
      .then((results) => {
        if (!cancelled) setState({ kind: 'done', results });
      })
      .catch((err) => {
        if (!cancelled) {
          setState({ kind: 'failed', message: (err as Error)?.message ?? 'verification failed' });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [bytes]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  return (
    <div className="sign-overlay">
      <div
        className="sign-modal limits-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Signatures in ${sourceName}`}
      >
        <header className="sign-modal-header">
          <div>
            <h2>Signatures</h2>
            <p className="sign-modal-sub" title={sourceName}>
              {sourceName}
            </p>
          </div>
          <button className="icon-close" onClick={onClose} aria-label="Close" title="Close">
            ✕
          </button>
        </header>

        <div className="sign-modal-body limits-body">
          {state.kind === 'loading' && <p className="side-hint">Checking signatures…</p>}
          {state.kind === 'failed' && (
            <p className="side-hint">Could not check the signatures: {state.message}</p>
          )}
          {state.kind === 'done' && state.results.length === 0 && (
            <p className="side-hint">No embedded signatures were found in this file.</p>
          )}
          {state.kind === 'done' &&
            state.results.map((sig) => {
              const status = statusOf(sig);
              return (
                <div className={`sig-card ${status.cls}`} key={sig.index}>
                  <div className="sig-status">
                    <span className="sig-dot" aria-hidden />
                    <b>{status.label}</b>
                    {sig.fieldName && <span className="sig-field">field “{sig.fieldName}”</span>}
                  </div>
                  {sig.error && <p className="sig-line">{sig.error}</p>}
                  {sig.signer && (
                    <p className="sig-line">
                      Signed by <b>{sig.signer}</b>
                      {sig.selfSigned && <span className="sig-flag">self-signed</span>}
                    </p>
                  )}
                  {sig.issuer && !sig.selfSigned && <p className="sig-line">Issued by {sig.issuer}</p>}
                  {sig.certValidUntil && (
                    <p className="sig-line">
                      Certificate valid {formatDate(sig.certValidFrom)} –{' '}
                      {formatDate(sig.certValidUntil)}
                    </p>
                  )}
                  {sig.signingTime && <p className="sig-line">Signed {formatDate(sig.signingTime)}</p>}
                </div>
              );
            })}
          {state.kind === 'done' && state.results.length > 0 && (
            <p className="side-hint">
              “Intact” means the file has not changed since it was signed. A browser cannot check
              the signer against a certificate authority, so identity is shown as declared, not
              confirmed.
            </p>
          )}
        </div>

        <footer className="sign-modal-footer">
          <span className="spacer" />
          <button className="btn primary" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
