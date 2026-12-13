/**
 * Email adapter seam — Postmark first, one provider, no committed production
 * identity. The provider wire-up lives here and nowhere else.
 *
 * Credentials arrive per-request from the consent sheet and live only in the
 * request record; the sender module never sees them beyond the send call.
 */
import type { ProviderConnection } from './types';

export interface EmailPayload {
  /** Sender address — verified sender domain from the connection. */
  from: string;
  /** Recipient address. */
  to: string;
  subject: string;
  /** Plain-text body. The tracked link rides inside it. */
  text: string;
}

export type SendEmailResult =
  | { ok: true; messageId: string }
  | { ok: false; reason: string };

export interface EmailSender {
  send(connection: ProviderConnection, payload: EmailPayload): Promise<SendEmailResult>;
}

const POSTMARK_ENDPOINT = 'https://api.postmarkapp.com/email';

/**
 * Postmark wire-up — plain fetch, no extra dependencies. The outbound email
 * goes to api.postmarkapp.com with the request's server token and from
 * address; response errors map to a user-readable failure.
 */
export const postmarkSender: EmailSender = {
  async send(connection, payload) {
    let response: Response;
    try {
      response = await fetch(POSTMARK_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Postmark-Server-Token': connection.serverToken,
        },
        body: JSON.stringify({
          From: payload.from,
          To: payload.to,
          Subject: payload.subject,
          TextBody: payload.text,
        }),
      });
    } catch (err) {
      return {
        ok: false,
        reason: `Could not reach the email provider — check the server token and your network. (${(err as Error)?.message ?? 'network error'})`,
      };
    }

    if (response.ok) {
      let messageId = '';
      try {
        const body = await response.json();
        messageId = typeof body?.MessageID === 'string' ? body.MessageID : '';
      } catch {
        // A 200 with an unparseable body still counts as sent — Postmark
        // semantics, not ours, so we don't invent one.
      }
      return { ok: true, messageId };
    }

    let reason = `The email provider rejected the request (HTTP ${response.status}).`;
    try {
      const body = await response.json();
      const details = Array.isArray(body?.ErrorDescription) ? body.ErrorDescription.join(', ') : body?.ErrorDescription ?? body?.Message ?? '';
      if (typeof details === 'string' && details.length > 0) {
        reason = details;
      } else if (typeof body?.Message === 'string' && body.Message.length > 0) {
        reason = body.Message;
      }
    } catch {
      // body unreadable — keep the HTTP-code reason
    }
    if (response.status === 401 || response.status === 403) {
      reason = 'The server token was rejected — check the token and that it belongs to the verified sender domain.';
    }
    return { ok: false, reason };
  },
};
