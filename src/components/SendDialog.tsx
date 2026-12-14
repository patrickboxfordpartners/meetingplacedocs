/**
 * "Send the signed document" dialog. The app never uploads anything, so
 * sending means one of two local paths: the OS share sheet when the
 * browser can attach files to it, or a prefilled draft in the visitor's
 * own mail client with the already-downloaded file attached by hand.
 */
import { useMemo, useState } from 'react';
import { buildMailtoUrl, canShareFile, isPlausibleEmail } from '../lib/send';

interface Props {
  fileName: string;
  bytes: Uint8Array;
  onClose: () => void;
}

export default function SendDialog({ fileName, bytes, onClose }: Props) {
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState(`Signed document: ${fileName}`);
  const [note, setNote] = useState(
    'Hi,\n\nPlease find the signed document attached.\n\n' +
      `(The file "${fileName}" was just downloaded — attach it from your downloads folder.)\n`
  );
  const [shareFailed, setShareFailed] = useState(false);

  const file = useMemo(
    () => new File([bytes.slice().buffer as ArrayBuffer], fileName, { type: 'application/pdf' }),
    [bytes, fileName]
  );
  const shareable = canShareFile(file);
  const ready = isPlausibleEmail(to);

  async function share() {
    try {
      await navigator.share({
        files: [file],
        title: subject,
        text: `Signed document: ${fileName}${ready ? ` — for ${to.trim()}` : ''}`,
      });
      onClose();
    } catch (err) {
      // AbortError means the visitor cancelled the sheet; that is not a failure.
      if ((err as Error)?.name !== 'AbortError') setShareFailed(true);
    }
  }

  return (
    <div className="sign-overlay">
      <div className="sign-modal limits-modal" role="dialog" aria-modal="true" aria-label="Send the signed document">
        <header className="sign-modal-header">
          <div>
            <h2>Send the signed document</h2>
            <p className="sign-modal-sub">The file is already downloaded. Nothing is uploaded anywhere.</p>
          </div>
          <button className="icon-close" onClick={onClose} aria-label="Close" title="Close">
            ✕
          </button>
        </header>

        <div className="sign-modal-body limits-body">
          <label className="sign-field">
            <span>Send to</span>
            <input
              type="email"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="recipient@example.com"
              autoFocus
            />
          </label>
          <label className="sign-field">
            <span>Subject</span>
            <input type="text" value={subject} onChange={(e) => setSubject(e.target.value)} />
          </label>
          <label className="sign-field">
            <span>Message</span>
            <textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          {shareFailed && (
            <p className="side-hint">
              The share sheet was not available in this browser. Use the email draft instead and
              attach the downloaded file.
            </p>
          )}
        </div>

        <footer className="sign-modal-footer">
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          {shareable && (
            <button className="btn" onClick={() => void share()} title="Share the file with another app on this device">
              Share file…
            </button>
          )}
          <a
            className={`btn primary${ready ? '' : ' disabled'}`}
            href={ready ? buildMailtoUrl({ to, subject, body: note }) : undefined}
            aria-disabled={!ready}
            onClick={(e) => {
              if (!ready) e.preventDefault();
            }}
          >
            Open email draft
          </a>
        </footer>
      </div>
    </div>
  );
}
