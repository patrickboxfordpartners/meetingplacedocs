/**
 * Signed-input detection.
 *
 * The app warns before editing a PDF that carries digital signatures, so it
 * needs to know which loaded sources are signed. Only fields that actually
 * hold a signature count — unsigned "sign here" placeholders from a signing
 * service invalidate nothing.
 */
import type { PDF } from '@libpdf/core';

/** Count the signature fields that carry a signature. */
export async function detectSignedSignatureCount(pdf: PDF): Promise<number> {
  let form;
  try {
    form = await pdf.getForm();
  } catch {
    return 0;
  }
  if (!form) return 0;
  let count = 0;
  for (const field of form.getSignatureFields()) {
    try {
      if (field.isSigned()) count += 1;
    } catch {
      // An unreadable field is not evidence of a signature.
    }
  }
  return count;
}
