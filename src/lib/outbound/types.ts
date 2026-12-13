/**
 * Outbound signing — shared types.
 *
 * One request = one recipient = one signer state. The document copy and the
 * email connection live only as long as this request lives. Everything here
 * stays out of logs, telemetry, and URLs except the session id, which is the
 * capability token for the tracked link.
 */

/** Normalized email provider identifiers. Postmark only for the first milestone. */
export type OutboundProvider = 'postmark';

/**
 * Connection fields per provider. For Postmark: serverToken (an API server
 * token for the verified sender's mail server) and fromEmail (the verified
 * sender address used as the From header). Never aggregated, never persisted
 * beyond the request lifecycle.
 */
export interface ProviderConnection {
  provider: OutboundProvider;
  serverToken: string;
  fromEmail: string;
}

/** Ephemeral request record — stored server-side, deleted on completion or expiry. */
export interface OutboundRecord {
  /** Unguessable capability token (UUID). Appears in the tracked link only. */
  sessionId: string;
  /** Recipient address — lives only with the request. */
  recipientEmail: string;
  /** Sender address — the email the completion email goes to. */
  senderEmail: string;
  /** Optional message from the sender. */
  message?: string;
  /** Email connection — transient, deleted with the request. */
  connection: ProviderConnection;
  /** Blob path of the document. Server-verified via head() before sending. */
  documentPath: string;
  /** Declared size in bytes. Server is authoritative for size via the blob metadata. */
  sizeBytes: number;
  /** Declared page count. Server enforces the cap; it cannot re-verify it cheaply. */
  pageCount: number;
  /** Send time (ISO). */
  sentAt: string;
  /** Expiry (ISO) — hard-delete 1-day TTL. */
  expiresAt: string;
  /** Record lifecycle state. */
  status: 'pending' | 'completed' | 'failed';
  /** Completion time (ISO). Set when the request completes. */
  completedAt?: string;
  /**
   * The completed artifact's blob path (`outbound/{sessionId}/completed.pdf`).
   * Produced at completion; retained for the sender's email-back (Phase D).
   */
  artifactPath?: string;
  /** Declared size of the completed artifact in bytes. */
  artifactSizeBytes?: number;
  /** Signer name captured with the completion (optional — the pad is the default). */
  signerName?: string;
}

/** What the browser/client computes and posts to /api/send. */
export interface SendRequestInput {
  recipientEmail: string;
  senderEmail: string;
  message?: string;
  sessionId: string;
  provider: OutboundProvider;
  providerFields: {
    serverToken: string;
    fromEmail: string;
  };
  pageCount: number;
  /** Blob path returned by the upload — server-verified via head(). */
  documentPath: string;
}

export type SendResult =
  | { ok: true; sessionId: string; signingUrl: string }
  | { ok: false; reason: string };

/** What the view / POST /complete sends: the session and where the artifact landed. */
export interface CompleteRequestInput {
  sessionId: string;
  /** Blob path of the completed artifact — must match the session convention. */
  artifactPath: string;
  signerName?: string;
}

export type CompleteResult =
  | { ok: true; sessionId: string; status: 'completed' }
  | { ok: false; reason: string };
