/**
 * Send-for-signatures consent sheet — the outbound milestone's first half.
 *
 * One request = one recipient. The document, the recipient + sender email
 * addresses, and the email provider connection are handled server-side only
 * for the request's life — deleted on completion or expiry. This sheet says
 * exactly that before anything leaves the device.
 *
 * Provider fields (Postmark server token + from email) are never persisted;
 * they are cleared from the form on close and after send.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { buildPdf } from '../lib/builder';
import type { PageItem, SourceDoc } from '../lib/types';
import { sendOutbound } from '../lib/outbound/client';

interface Props {
  open: boolean;
  sources: SourceDoc[];
  pages: PageItem[];
  onClose: () => void;
}

type Phase = 'idle' | 'preparing' | 'uploading' | 'sending' | 'done' | 'error';

const CONSENT =
  'will be handled server-side until this request completes or expires';

export default function SendSheet({ open, sources, pages, onClose }: Props) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [provider, setProvider] = useState<'postmark'>('postmark');
  const [error, setError] = useState<string | null>(null);
  const [recipientEmail, setRecipientEmail] = useState('');
  const [senderEmail, setSenderEmail] = useState('');
  const [message, setMessage] = useState('');
  const [serverToken, setServerToken] = useState('');
  const [fromEmail, setFromEmail] = useState('');
  const [documentSizeLabel, setDocumentSizeLabel] = useState<string | null>(null);
  const sending = useRef(false);

  // Clear all fields when the sheet closes — credentials and addresses
  // never linger beyond the session.
  const reset = useCallback(() => {
    setProvider('postmark');
    setPhase('idle');
    setError(null);
    setRecipientEmail('');
    setSenderEmail('');
    setMessage('');
    setServerToken('');
    setFromEmail('');
    setDocumentSizeLabel(null);
    sending.current = false;
  }, []);

  useEffect(() => {
    if (!open) reset();
  }, [open, reset]);

  // Lock body scroll while the sheet is open.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  async function runSend() {
    if (sending.current) return;
    sending.current = true;
    setError(null);
    setPhase('preparing');
    try {
      setPhase('uploading');
      const result = await sendOutbound(
        {
          recipientEmail,
          senderEmail,
          message: message || undefined,
          providerFields: { serverToken, fromEmail },
        },
        {
          prepare: async () => {
            const built = await buildPdf(sources, pages);
            setDocumentSizeLabel(`${built.pageCount} page${built.pageCount === 1 ? '' : 's'} · ${Math.round(built.bytes.byteLength / 1024)} KB`);
            return built;
          },
        }
      );
      if (result.ok) {
        setPhase('done');
      } else {
        setPhase('error');
        setError(result.reason ?? 'The request could not be sent.');
      }
    } catch (err) {
      setPhase('error');
      setError((err as Error)?.message ?? 'The request could not be sent.');
    } finally {
      sending.current = false;
    }
  }

  const busy = phase === 'preparing' || phase === 'uploading' || phase === 'sending';

  const canSend =
    !busy &&
    recipientEmail.trim().length > 0 &&
    senderEmail.trim().length > 0 &&
    serverToken.trim().length >= 10 &&
    fromEmail.trim().length > 0 &&
    pages.length > 0;

  if (!open) return null;

  const stageText =
    phase === 'preparing' ? 'Preparing the document…' :
    phase === 'uploading' ? 'Uploading the document…' :
    'Sending the request…';

  return (
    <div className="sign-overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="sign-modal" role="dialog" aria-modal="true" aria-label="Send for signatures">
        <header className="sign-modal-header">
          <div>
            <h2>Send for signatures</h2>
            <p className="sign-modal-sub">
              Email the prepared document to a recipient — they’ll get a tracked signing link.
            </p>
          </div>
          <button className="icon-close" onClick={() => !busy && onClose()} aria-label="Close" title="Close">
            ✕
          </button>
        </header>

        <div className="sign-modal-body send-body">
          <div className="sign-sidebar send-sidebar">
            {phase === 'done' && (
              <div className="send-success">
                <div className="glyph">✓</div>
                <h3>Request sent</h3>
                <p>
                  The recipient will receive a tracked link. The document, your addresses and the
                  connection will be deleted when the request completes or expires — about 24 hours
                  from now.
                </p>
              </div>
            )}

            {phase === 'error' && (
              <div className="send-error" role="alert">
                <div className="glyph">✕</div>
                <h3>Couldn’t complete the send</h3>
                <p>{error}</p>
                <p className="fine">Nothing was kept — the document was not sent.</p>
              </div>
            )}

            <div className={phase === 'done' || phase === 'error' ? 'send-side-hidden' : undefined}>
              <label className="sign-field">
                Recipient email
                <input
                  type="email"
                  value={recipientEmail}
                  onChange={(e) => setRecipientEmail(e.target.value)}
                  placeholder="recipient@example.com"
                  autoComplete="off"
                  spellCheck={false}
                />
                <span className="field-hint">The person who will sign the document.</span>
              </label>

              <label className="sign-field">
                Your email — where the completion email goes
                <input
                  type="email"
                  value={senderEmail}
                  onChange={(e) => setSenderEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="off"
                  spellCheck={false}
                />
                <span className="field-hint">Only used to send the completion email back to you.</span>
              </label>

              <label className="sign-field">
                Message (optional)
                <input
                  type="text"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Please review and sign — a tracked link will reach you"
                  maxLength={2000}
                />
              </label>

              <div className="send-provider">
                <div className="send-provider-head">
                  <span className="send-provider-label">Connect email provider</span>
                </div>
                <label className="sign-field">
                  Provider
                  <select
                    value={provider}
                    onChange={(e) => setProvider(e.target.value as 'postmark')}
                    aria-label="Email provider"
                  >
                    <option value="postmark">Postmark — email (first)</option>
                    <option value="smtp" disabled>SMTP — coming later</option>
                    <option value="google-workspace" disabled>Google Workspace — coming later</option>
                  </select>
                  <span className="field-hint">
                    Postmark is the only email provider available today; SMTP and Google Workspace
                    land behind the same seam.
                  </span>
                </label>
                <label className="sign-field">
                  Postmark server token
                  <input
                    type="password"
                    value={serverToken}
                    onChange={(e) => setServerToken(e.target.value)}
                    placeholder="Postmark server token"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <span className="field-hint">
                    Enables only this request. It never leaves the request record, never persists,
                    and never appears anywhere but the tracked-link send.
                  </span>
                </label>
                <label className="sign-field">
                  Verified sender address (From)
                  <input
                    type="email"
                    value={fromEmail}
                    onChange={(e) => setFromEmail(e.target.value)}
                    placeholder="you@example.com"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <span className="field-hint">Verified sender domain for the connection.</span>
                </label>
              </div>

              <p className="send-consent">
                <strong>Leaves your device:</strong> the document copy, your recipient’s address,
                and your email provider connection {CONSENT}. The
                recipient receives an email with a tracked signing link, not the document. Your own
                email address is never sent to the recipient — it is only used for the completion
                email back to you.
              </p>

              {documentSizeLabel && (
                <p className="send-size">
                  <strong>Prepared:</strong> {documentSizeLabel}
                </p>
              )}
            </div>
          </div>

          <div className="send-side-note">
            <div className="note-card">
              <span className="glyph">① </span>
              <h3>Send</h3>
              <p>
                The recipient gets a tracked link to a public signing view. Your prepared
                document leaves your browser at this point — everything else stays local.
              </p>
            </div>
            <div className="note-card">
              <span className="glyph">② </span>
              <h3>Recipient signs</h3>
              <p>
                The link is for one recipient, for one signing session, valid for 24 hours. The
                signing view shows the document; the signer draws their signature; nothing is
                uploaded.
              </p>
            </div>
            <div className="note-card">
              <span className="glyph">③ </span>
              <h3>You get it back</h3>
              <p>
                When the recipient completes, you receive an email with the completed document
                and summary of who signed and when. On failure, you get an explicit failure
                email — never silence.
              </p>
            </div>
          </div>
        </div>

        <footer className="sign-modal-footer">
          <span className="footer-hint">
            {phase === 'idle' && 'One recipient, one signing session, one document.'}
            {busy && stageText}
            {phase === 'done' && 'The request is tracked by the server until it completes or expires.'}
            {phase === 'error' && 'The send did not complete — nothing was kept.'}
          </span>
          <span className="spacer" />
          {phase === 'done' ? (
            <button className="btn primary" onClick={onClose}>
              Done
            </button>
          ) : (
            <>
              <button className="btn" onClick={onClose} disabled={busy}>
                Cancel
              </button>
              <button className="btn primary" disabled={!canSend || busy} onClick={runSend}>
                {busy ? stageText : 'Send for signatures'}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
