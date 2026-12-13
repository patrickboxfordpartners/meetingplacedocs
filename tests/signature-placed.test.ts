import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { PDF, PdfArray, PdfNumber } from '@libpdf/core';
import { signPdf, type SignSpec } from '../src/lib/signing';

/**
 * Signing-with-placement tests — the DocuSign-style flow: the drawn
 * signature appearance is placed on a specific page, then the PAdES
 * signature is applied on top. The throwaway PKI is generated per run —
 * nothing certificate-bearing is committed.
 */

let opensslAvailable = false;
try {
  execSync('openssl version', { stdio: 'ignore' });
  opensslAvailable = true;
} catch {
  opensslAvailable = false;
}

const TEST_PASSWORD = 'test-only-password';

// Build a tiny valid RGBA PNG on the fly — a fixture that survives the
// embedded PNG decoder, never committed as a real asset.
function makePng(width = 8, height = 8, rgba = [20, 40, 60, 255]): Uint8Array {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const toChunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crc = crc32(Buffer.concat([typeBuf, data])) >>> 0;
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc, 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const row = Buffer.alloc(1 + width * 4);
  row[0] = 0; // filter: none
  for (let x = 0; x < width; x++) {
    const o = 1 + x * 4;
    row[o] = rgba[0];
    row[o + 1] = rgba[1];
    row[o + 2] = rgba[2];
    row[o + 3] = rgba[3];
  }
  const raw = Buffer.concat(Array(height).fill(row));
  const png = Buffer.concat([
    signature,
    toChunk('IHDR', ihdr),
    toChunk('IDAT', deflateSync(raw)),
    toChunk('IEND', Buffer.alloc(0)),
  ]);
  return new Uint8Array(png);
}
const PNG_FIXTURE = makePng(8, 8);

let workDir = '';
let fixtureBytes: Uint8Array;
let p12Bytes: Uint8Array;

beforeAll(async () => {
  if (!opensslAvailable) return;

  workDir = mkdtempSync(join(tmpdir(), 'pdf-utility-placed-sign-test-'));
  const keyPem = join(workDir, 'key.pem');
  const certPem = join(workDir, 'cert.pem');
  const p12Path = join(workDir, 'test.p12');

  execSync(
    `openssl req -x509 -newkey rsa:2048 -keyout "${keyPem}" -out "${certPem}" -days 2 -nodes -subj "/CN=Test Signer/O=PDF Utility Tests/C=US"`,
    { stdio: 'ignore' }
  );
  execSync(
    `openssl pkcs12 -export -in "${certPem}" -inkey "${keyPem}" -out "${p12Path}" -passout "pass:${TEST_PASSWORD}"`,
    { stdio: 'ignore' }
  );
  p12Bytes = new Uint8Array(readFileSync(p12Path));

  const pdf = PDF.create();
  const p1 = pdf.addPage({ width: 612, height: 792 });
  p1.drawText('first page content', { x: 50, y: 700, size: 16 });
  pdf.addPage({ width: 612, height: 792 });
  fixtureBytes = await pdf.save();
}, 120_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

function spec(overrides: Partial<SignSpec> = {}): SignSpec {
  return {
    p12Bytes,
    password: TEST_PASSWORD,
    reason: 'Test signing',
    location: 'Test City',
    ...overrides,
  };
}

describe('signPdf with placement', () => {
  it.skipIf(!opensslAvailable)('draws a typed-name appearance and signs', async () => {
    const result = await signPdf(
      fixtureBytes,
      spec({
        signerName: 'Test Signer',
        placements: [
          {
            pageIndex: 0,
            rect: { x: 50, y: 300, width: 220, height: 90 },
          },
        ],
      })
    );

    expect(result.bytes.byteLength).toBeGreaterThan(fixtureBytes.byteLength);
    expect(result.level).toBe('B-B');

    const reloaded = await PDF.load(result.bytes);
    expect(reloaded.getPageCount()).toBe(2);
    const form = await reloaded.getForm();
    expect(form?.getSignatureFields().filter((f) => f.isSigned()) ?? []).toHaveLength(1);
  }, 30_000);

  it.skipIf(!opensslAvailable)('embeds the drawn signature image and signs', async () => {
    const result = await signPdf(
      fixtureBytes,
      spec({
        signaturePng: PNG_FIXTURE,
        placements: [
          {
            pageIndex: 1,
            rect: { x: 40, y: 110, width: 220, height: 80 },
          },
        ],
      })
    );

    const reloaded = await PDF.load(result.bytes);
    expect(reloaded.getPageCount()).toBe(2);
    const form = await reloaded.getForm();
    expect(form?.getSignatureFields().filter((f) => f.isSigned()) ?? []).toHaveLength(1);
  }, 30_000);

  it.skipIf(!opensslAvailable)('draws the appearance on several pages at once', async () => {
    const result = await signPdf(
      fixtureBytes,
      spec({
        signerName: 'Test Signer',
        placements: [
          { pageIndex: 0, rect: { x: 50, y: 300, width: 220, height: 90 } },
          { pageIndex: 1, rect: { x: 40, y: 110, width: 220, height: 80 } },
        ],
      })
    );

    const reloaded = await PDF.load(result.bytes);
    expect(reloaded.getPageCount()).toBe(2);
    const form = await reloaded.getForm();
    expect(form?.getSignatureFields().filter((f) => f.isSigned()) ?? []).toHaveLength(1);
  }, 30_000);

  it.skipIf(!opensslAvailable)('rejects a placement that is not inside the page', async () => {
    await expect(
      signPdf(
        fixtureBytes,
        spec({
          placements: [{ pageIndex: 0, rect: { x: 0, y: 0, width: 10, height: 10 } }],
        })
      )
    ).rejects.toThrow(/not inside the page|too small/i);
  }, 30_000);

  it.skipIf(!opensslAvailable)('rejects a placement on a missing page', async () => {
    await expect(
      signPdf(
        fixtureBytes,
        spec({
          placements: [{ pageIndex: 99, rect: { x: 50, y: 300, width: 220, height: 90 } }],
        })
      )
    ).rejects.toThrow(/page 100/i);
  }, 30_000);

  it.skipIf(!opensslAvailable)('rejects an unreadable signature PNG with a readable error', async () => {
    await expect(
      signPdf(
        fixtureBytes,
        spec({
          signaturePng: new Uint8Array([1, 2, 3, 4]),
          placements: [{ pageIndex: 0, rect: { x: 50, y: 300, width: 220, height: 90 } }],
        })
      )
    ).rejects.toThrow(/signature image/i);
  }, 30_000);

  it.skipIf(!opensslAvailable)('signs without placement exactly as before (invisible field)', async () => {
    const result = await signPdf(fixtureBytes, spec());
    const reloaded = await PDF.load(result.bytes);
    const form = await reloaded.getForm();
    expect(form?.getSignatureFields().filter((f) => f.isSigned()) ?? []).toHaveLength(1);
  }, 30_000);
  it.skipIf(!opensslAvailable)('signs a placement on rotated pages', async () => {
    const pdf = PDF.create();
    for (const rotation of [90, 180, 270] as const) {
      pdf.addPage({ width: 612, height: 792 }).setRotation(rotation);
    }
    const rotated = await pdf.save();

    const result = await signPdf(
      rotated,
      spec({
        signerName: 'Test Signer',
        signaturePng: PNG_FIXTURE,
        placements: [
          // Tall in content space = wide as displayed on the quarter-turned pages.
          { pageIndex: 0, rect: { x: 300, y: 100, width: 80, height: 240 } },
          { pageIndex: 1, rect: { x: 50, y: 300, width: 220, height: 90 } },
          { pageIndex: 2, rect: { x: 300, y: 100, width: 80, height: 240 } },
        ],
      })
    );

    const reloaded = await PDF.load(result.bytes);
    expect(reloaded.getPages().map((p) => p.rotation)).toEqual([90, 180, 270]);
    const form = await reloaded.getForm();
    expect(form?.getSignatureFields().filter((f) => f.isSigned()) ?? []).toHaveLength(1);
  }, 30_000);

  it.skipIf(!opensslAvailable)('checks placements against a crop box that does not start at the origin', async () => {
    const pdf = PDF.create();
    const page = pdf.addPage({ width: 612, height: 792 });
    page.dict.set('CropBox', new PdfArray([100, 100, 500, 700].map((n) => PdfNumber.of(n))));
    const cropped = await pdf.save();

    // Inside the visible 400x600 area, in the top-right corner.
    const inside = await signPdf(
      cropped,
      spec({ placements: [{ pageIndex: 0, rect: { x: 380, y: 600, width: 110, height: 90 } }] })
    );
    expect(inside.level).toBe('B-B');

    // Inside the media box but cropped away, so it would never be seen.
    await expect(
      signPdf(cropped, spec({ placements: [{ pageIndex: 0, rect: { x: 10, y: 10, width: 80, height: 80 } }] }))
    ).rejects.toThrow(/not inside the page/i);
  }, 30_000);
});
