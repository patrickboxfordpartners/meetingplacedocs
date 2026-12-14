// Verifies digital signatures in a loaded PDF, entirely in the browser.
//
// What this checks, per signature: the CMS/PKCS#7 blob embedded in the
// signature dictionary is parsed, the signed byte ranges are hashed and
// compared against the signer's message digest, and the signature itself
// is verified against the signer's certificate. Together those prove the
// signed content has not changed since signing.
//
// What this cannot check: whether the signer's certificate chains to a
// trusted root. Browsers expose no OS trust store, so the UI reports the
// signer and issuer and states this limit plainly instead of guessing.

export interface SignatureVerification {
  /** 1-based position of the signature in the file. */
  index: number;
  /** Signature field name (/T), when present. */
  fieldName: string | null;
  /** True when the digest and signature verify (content unchanged). */
  intact: boolean;
  /** True when the signed byte ranges span the whole current file. */
  coversWholeDocument: boolean;
  signer: string | null;
  issuer: string | null;
  selfSigned: boolean;
  signingTime: string | null;
  certValidFrom: string | null;
  certValidUntil: string | null;
  /** Set when the blob could not even be parsed/verified. */
  error: string | null;
}

interface ByteRangeHit {
  index: number; // match position in the file text, for /T lookup
  ranges: [number, number, number, number];
}

function toLatin1(bytes: Uint8Array): string {
  // String.fromCharCode over chunks; the regexes below only ever match
  // ASCII, so a byte-per-char view of the whole file is safe.
  const CHUNK = 0x8000;
  let out = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, Math.min(i + CHUNK, bytes.length)));
  }
  return out;
}

function findByteRanges(text: string): ByteRangeHit[] {
  const re = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
  const hits: ByteRangeHit[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    hits.push({
      index: m.index,
      ranges: [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])],
    });
  }
  return hits;
}

function findContents(text: string, from: number): Uint8Array | null {
  // The /Contents hex string of a signature dictionary follows its
  // ByteRange entry. Stop searching at the next ByteRange so signatures
  // never steal each other's blobs.
  const rest = text.slice(from);
  const nextRange = rest.indexOf('/ByteRange', '/ByteRange ['.length);
  const window = nextRange === -1 ? rest : rest.slice(0, nextRange);
  const m = /\/Contents\s*<([0-9A-Fa-f\s]+)>/.exec(window);
  if (!m) return null;
  const hex = m[1].replace(/\s+/g, '');
  if (hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function findFieldName(text: string, byteRangeIndex: number): string | null {
  // /T (field name) appears before /ByteRange in the same dictionary.
  const before = text.slice(Math.max(0, byteRangeIndex - 4096), byteRangeIndex);
  const matches = [...before.matchAll(/\/T\s*\(((?:\\.|[^\\)])*)\)/g)];
  const last = matches[matches.length - 1];
  if (!last) return null;
  return last[1].replace(/\\([()\\])/g, '$1') || null;
}

function signedContent(bytes: Uint8Array, [a, b, c, d]: [number, number, number, number]): Uint8Array | null {
  if (a < 0 || b < 0 || c < 0 || d < 0) return null;
  if (a + b > bytes.length || c + d > bytes.length || c < a + b) return null;
  const out = new Uint8Array(b + d);
  out.set(bytes.subarray(a, a + b), 0);
  out.set(bytes.subarray(c, c + d), b);
  return out;
}

function cnOf(rdn: { typesAndValues: { type: string; value: { valueBlock: { value: string } } }[] }): string | null {
  const cn = rdn.typesAndValues.find((tv) => tv.type === '2.5.4.3');
  return cn?.value.valueBlock.value || null;
}

/** Quick check: does the file contain any embedded signature blobs? */
export function hasSignatureBlobs(bytes: Uint8Array): boolean {
  return /\/ByteRange\s*\[/.test(toLatin1(bytes));
}

export async function verifySignatures(bytes: Uint8Array): Promise<SignatureVerification[]> {
  // pkijs is heavy, so it only loads when a signed document is checked.
  const [pkijs, asn1js] = await Promise.all([import('pkijs'), import('asn1js')]);
  try {
    pkijs.getCrypto();
  } catch {
    const crypto = globalThis.crypto;
    pkijs.setEngine(
      'webcrypto',
      new pkijs.CryptoEngine({ name: 'webcrypto', crypto, subtle: crypto.subtle })
    );
  }

  const text = toLatin1(bytes);
  const hits = findByteRanges(text);
  const results: SignatureVerification[] = [];

  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    const base: SignatureVerification = {
      index: i + 1,
      fieldName: findFieldName(text, hit.index),
      intact: false,
      coversWholeDocument: hit.ranges[0] === 0 && hit.ranges[2] + hit.ranges[3] === bytes.length,
      signer: null,
      issuer: null,
      selfSigned: false,
      signingTime: null,
      certValidFrom: null,
      certValidUntil: null,
      error: null,
    };

    try {
      const contents = findContents(text, hit.index);
      const content = signedContent(bytes, hit.ranges);
      if (!contents || !content) throw new Error('signature blob is missing or its byte range is out of bounds');

      const asn1 = asn1js.fromBER(contents.buffer as ArrayBuffer);
      if (asn1.offset === -1) throw new Error('signature blob is not valid ASN.1');
      const info = new pkijs.ContentInfo({ schema: asn1.result });
      const signedData = new pkijs.SignedData({ schema: info.content });
      if (!signedData.signerInfos.length) throw new Error('signature blob contains no signer');

      const signerInfo = signedData.signerInfos[0];
      const certs = (signedData.certificates ?? []).filter(
        (c): c is InstanceType<typeof pkijs.Certificate> => c instanceof pkijs.Certificate
      );
      const sid = signerInfo.sid;
      const cert =
        sid instanceof pkijs.IssuerAndSerialNumber
          ? certs.find(
              (c) =>
                c.issuer.isEqual(sid.issuer) &&
                c.serialNumber.isEqual(sid.serialNumber)
            )
          : undefined;

      if (cert) {
        base.signer = cnOf(cert.subject) ?? cert.subject.typesAndValues.map((tv) => tv.value.valueBlock.value).join(', ');
        base.issuer = cnOf(cert.issuer) ?? cert.issuer.typesAndValues.map((tv) => tv.value.valueBlock.value).join(', ');
        base.selfSigned = cert.subject.isEqual(cert.issuer);
        base.certValidFrom = cert.notBefore.value.toISOString();
        base.certValidUntil = cert.notAfter.value.toISOString();
      }

      const timeAttr = signerInfo.signedAttrs?.attributes.find((a) => a.type === '1.2.840.113549.1.9.5');
      const timeValue = timeAttr?.values[0]?.valueBlock?.value as Date | undefined;
      if (timeValue instanceof Date) base.signingTime = timeValue.toISOString();

      // checkChain stays false: there is no trust store in the browser,
      // so this verifies integrity only, never signer trust.
      base.intact = await signedData.verify({
        signer: 0,
        data: content.buffer as ArrayBuffer,
        checkChain: false,
      });
      if (!base.intact) base.error = 'the document changed after this signature was applied';
    } catch (err) {
      base.error = `could not verify: ${(err as Error)?.message ?? 'malformed signature'}`;
    }
    results.push(base);
  }
  return results;
}
