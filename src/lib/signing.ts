/**
 * Signing the prepared PDF with a local identity certificate (.p12/.pfx).
 *
 * This is the Milestone 3 signing path for the tool: it signs the exact
 * prepared artifact in the browser — no upload, no Documenso handoff.
 *
 * Security posture:
 *  - The .p12 file and password are read into memory only. They are never
 *    written to disk, never uploaded, never logged, and never persisted.
 *  - When no timestamp authority URL is provided, nothing leaves the
 *    browser. When one is provided, the document digest is sent to that
 *    authority to obtain a trusted RFC 3161 timestamp (PAdES B-T) — the UI
 *    says so explicitly.
 *  - Any signature produced here is invalidated by later edits (rotate,
 *    remove, reorder, or building a new PDF again). The signed artifact is
 *    a snapshot — re-sign after further edits.
 */
import { PDF, P12Signer, HttpTimestampAuthority } from '@libpdf/core';
import { isValidPlacementRect, type PlacementRect } from './signature-placement';
import { drawPlacedSignature } from './signature-draw';

/** A single page placement: 0-based page index + unrotated content-space rect */
export interface Placement {
  pageIndex: number;
  rect: PlacementRect;
}

export interface SignSpec {
  /** .p12/.pfx file contents */
  p12Bytes: Uint8Array;
  /** Password for the .p12/.pfx file (may be empty for passwordless files) */
  password: string;
  /** Reason for signing — included in the signature dictionary */
  reason?: string;
  /** Location where signing occurred */
  location?: string;
  /** RFC 3161 timestamp authority URL. Optional — enables PAdES B-T-level signing */
  tsaUrl?: string;
  /** Signing time written to the signature. Defaults to now. */
  signingTime?: Date;
  /**
   * Where the visible signature appearance is drawn — one entry per page the
   * user placed the signature on (optional). When set, a framed signature box
   * is drawn on each specified page, exactly where the user placed it,
   * immediately BEFORE the PAdES signature is applied.
   */
  placements?: Placement[];
  /** Signer name shown in the drawn appearance's meta line */
  signerName?: string;
  /** Drawn signature image (PNG bytes, transparent) — drawn inside the frame */
  signaturePng?: Uint8Array;
}

export interface SignResult {
  /** The signed PDF bytes */
  bytes: Uint8Array;
  /** PAdES level applied in the signature */
  level: 'B-B' | 'B-T';
  /** Signer key type (RSA or EC) */
  signerKeyType: 'RSA' | 'EC';
  /** Warnings emitted during signing */
  warnings: { code: string; message: string }[];
  /** What the user passed in (for the confirmation banner) */
  reason?: string;
  location?: string;
  /** When the signature was applied */
  signedAt: Date;
}

/**
 * Sign a prepared PDF with a local identity certificate.
 *
 * @throws Error with a user-readable message on any failure.
 */
export async function signPdf(sourceBytes: Uint8Array, spec: SignSpec): Promise<SignResult> {
  if (!spec.p12Bytes || spec.p12Bytes.byteLength === 0) {
    throw new Error('The certificate file is empty — pick a .p12/.pfx file again.');
  }
  if (spec.tsaUrl && !/^https?:\/\//i.test(spec.tsaUrl.trim())) {
    throw new Error(
      'Timestamp authority URL must start with http:// or https:// — or leave it empty to sign without a trusted timestamp.'
    );
  }

  let signer: P12Signer;
  try {
    signer = await P12Signer.create(spec.p12Bytes, spec.password);
  } catch (err) {
    throw new Error(
      `Could not read the signing certificate (.p12/.pfx): ${
        (err as Error)?.message ?? 'invalid file or password'
      }. Check the file and password.`,
      { cause: err }
    );
  }

  let pdf: PDF;
  try {
    pdf = await PDF.load(sourceBytes);
  } catch {
    throw new Error('Could not open the PDF to sign it — the prepared PDF may be corrupt.');
  }

  const tsaUrl = spec.tsaUrl?.trim() || undefined;
  const reason = spec.reason?.trim() || undefined;
  const location = spec.location?.trim() || undefined;
  const signingTime = spec.signingTime ?? new Date();

  // Draw the visible signature appearance first — the drawn content is then
  // covered by the PAdES signature, which is what keeps the artifact honest.
  if (spec.placements && spec.placements.length > 0) {
    for (const p of spec.placements) {
      const page = pdf.getPage(p.pageIndex);
      if (!page) {
        throw new Error(
          `Signature placement targets page ${p.pageIndex + 1}, which does not exist.`
        );
      }
      const box = page.getCropBox();
      if (!isValidPlacementRect(p.rect, box.width, box.height, box.x, box.y)) {
        throw new Error(
          'Signature placement is not inside the page — pick a larger area on the page.'
        );
      }
      try {
        await drawPlacedSignature(pdf, {
          pageIndex: p.pageIndex,
          rect: p.rect,
          signerName: spec.signerName?.trim() || undefined,
          signerDate: signingTime,
          signaturePng: spec.signaturePng,
        });
      } catch (err) {
        throw new Error(
          `Could not draw the signature on page ${p.pageIndex + 1}: ${
            (err as Error)?.message ?? 'unknown drawing error'
          }. Draw your signature again and try once more.`,
          { cause: err }
        );
      }
    }
  }

  let signResult;
  try {
    signResult = await pdf.sign({
      signer,
      reason,
      location,
      signingTime,
      ...(tsaUrl ? { timestampAuthority: new HttpTimestampAuthority(tsaUrl) } : {}),
    });
  } catch (err) {
    const message = (err as Error)?.message ?? 'unknown signing error';
    if (tsaUrl) {
      throw new Error(
        `Signature could not be completed with timestamping: ${message}. ` +
          'If the timestamp authority is unreachable or rejects the request, try leaving the timestamp URL empty for a basic signature.',
        { cause: err }
      );
    }
    throw new Error(`Could not sign the PDF: ${message}`, { cause: err });
  }

  return {
    bytes: signResult.bytes,
    level: tsaUrl ? 'B-T' : 'B-B',
    signerKeyType: signer.keyType,
    warnings: signResult.warnings.map((w) => ({ code: w.code, message: w.message })),
    reason,
    location,
    signedAt: signingTime,
  };
}
