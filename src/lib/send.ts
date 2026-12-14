// Helpers for the "send the signed document" step. The product is
// local-first, so nothing is ever posted to a server: the signed file is
// already downloaded, and these helpers either open the visitor's mail
// client with a prefilled draft (mailto) or hand the file to the OS share
// sheet where the browser supports sharing files.

export interface MailDraft {
  to: string;
  subject: string;
  body: string;
}

/** Basic shape check — the browser's mail client does the real validation. */
export function isPlausibleEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/**
 * Build a mailto: URL for a prefilled draft. Header-injection characters
 * are stripped from the recipient and everything is percent-encoded.
 */
export function buildMailtoUrl(draft: MailDraft): string {
  const to = draft.to.trim().replace(/[\r\n]/g, '');
  const subject = draft.subject.replace(/[\r\n]+/g, ' ').trim();
  const body = draft.body.replace(/\r\n/g, '\n');
  const params = new URLSearchParams({ subject, body });
  return `mailto:${encodeURIComponent(to)}?${params.toString()}`;
}

/** True when the browser can attach real files to the OS share sheet. */
export function canShareFile(file: File): boolean {
  try {
    return typeof navigator !== 'undefined' && !!navigator.canShare?.({ files: [file] });
  } catch {
    return false;
  }
}
