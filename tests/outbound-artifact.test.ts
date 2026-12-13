import { describe, expect, it } from 'vitest';
import { deflateSync, crc32 } from 'node:zlib';
import { PDF } from '@libpdf/core';
import { buildCompletedArtifact } from '../src/lib/outbound/artifact';

/** A tiny valid RGBA PNG — signed signatures must decode. */
function makePng(size = 8, rgba: [number, number, number, number] = [28, 40, 51, 255]): Uint8Array {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const typeBuf = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0);
    return Buffer.concat([len, typeBuf, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const scanline = Buffer.alloc(1 + size * 4);
  scanline[0] = 0; // filter: none
  for (let i = 0; i < size; i++) {
    scanline[1 + i * 4] = rgba[0];
    scanline[1 + i * 4 + 1] = rgba[1];
    scanline[1 + i * 4 + 2] = rgba[2];
    scanline[1 + i * 4 + 3] = rgba[3];
  }
  const raw = Buffer.alloc(size * scanline.length);
  for (let y = 0; y < size; y++) scanline.copy(raw, y * scanline.length);
  return new Uint8Array(
    Buffer.concat([
      signature,
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw)),
      chunk('IEND', Buffer.alloc(0)),
    ])
  );
}

const SIGNATURE_PNG = makePng();

async function makeFixture(pageCount: number): Promise<Uint8Array> {
  const pdf = PDF.create();
  for (let i = 0; i < pageCount; i++) {
    pdf.addPage({ width: 612, height: 800 });
  }
  return await pdf.save();
}

describe('buildCompletedArtifact', () => {
  it('produces a valid artifact with the same page count', async () => {
    const bytes = await makeFixture(3);
    const { bytes: artifact, pageCount, sizeBytes } = await buildCompletedArtifact(
      bytes,
      SIGNATURE_PNG,
      { signerName: 'Recipient', signerDate: new Date('2026-12-13T00:00:00Z') }
    );

    expect(pageCount).toBe(3);
    expect(sizeBytes).toBe(artifact.byteLength);
    expect(artifact.byteLength).toBeGreaterThan(0);

    const reloaded = await PDF.load(artifact);
    expect(reloaded.getPageCount()).toBe(3);
  });

  it('rejects an empty source document', async () => {
    await expect(buildCompletedArtifact(new Uint8Array(0), SIGNATURE_PNG)).rejects.toThrow();
  });

  it('rejects a missing signature', async () => {
    const bytes = await makeFixture(1);
    await expect(buildCompletedArtifact(bytes, new Uint8Array(0))).rejects.toThrow();
  });

  it('rejects a garbage (non-PDF) source document', async () => {
    const garbage = new Uint8Array([0x50, 0x4b, 0x07, 0x08, 0x12, 34, 56, 78, 90, 112]);
    await expect(buildCompletedArtifact(garbage, SIGNATURE_PNG)).rejects.toThrow();
  });

  it('rejects a garbage signature payload', async () => {
    const bytes = await makeFixture(1);
    const garbage = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    await expect(buildCompletedArtifact(bytes, garbage)).rejects.toThrow();
  });

  it('preserves the last page and the signature frame (frame increases the artifact size)', async () => {
    const single = await makeFixture(1);
    const { bytes: artifact } = await buildCompletedArtifact(
      single,
      SIGNATURE_PNG,
      { signerDate: new Date('2026-12-13T00:00:00Z') }
    );
    // Frame + signature + meta line can only add bytes.
    expect(artifact.byteLength).toBeGreaterThan(single.byteLength);
  });
});
