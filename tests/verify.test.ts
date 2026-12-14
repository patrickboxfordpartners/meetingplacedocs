import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDF } from '@libpdf/core';
import { signPdf } from '../src/lib/signing';
import { verifySignatures, hasSignatureBlobs } from '../src/lib/verify';

// Same throwaway-certificate approach as the signing tests: nothing
// certificate-bearing is committed.

let opensslAvailable = false;
try {
  execSync('openssl version', { stdio: 'ignore' });
  opensslAvailable = true;
} catch {
  opensslAvailable = false;
}

let workDir = '';
let unsignedBytes: Uint8Array;
let signedBytes: Uint8Array;

beforeAll(async () => {
  const pdf = PDF.create();
  pdf.addPage({ width: 612, height: 792 });
  unsignedBytes = await pdf.save();
  if (!opensslAvailable) return;

  workDir = mkdtempSync(join(tmpdir(), 'pdf-utility-verify-test-'));
  const keyPem = join(workDir, 'key.pem');
  const certPem = join(workDir, 'cert.pem');
  const p12Path = join(workDir, 'test.p12');
  execSync(
    `openssl req -x509 -newkey rsa:2048 -keyout "${keyPem}" -out "${certPem}" -days 2 -nodes -subj "/CN=Test Signer/O=PDF Utility Tests/C=US"`,
    { stdio: 'ignore' }
  );
  execSync(
    `openssl pkcs12 -export -in "${certPem}" -inkey "${keyPem}" -out "${p12Path}" -passout "pass:pw"`,
    { stdio: 'ignore' }
  );
  const p12Bytes = new Uint8Array(readFileSync(p12Path));
  signedBytes = (await signPdf(unsignedBytes, { p12Bytes, password: 'pw' })).bytes;
}, 120_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('hasSignatureBlobs', () => {
  it('is false for an unsigned PDF', () => {
    expect(hasSignatureBlobs(unsignedBytes)).toBe(false);
  });

  it.skipIf(!opensslAvailable)('is true after signing', () => {
    expect(hasSignatureBlobs(signedBytes)).toBe(true);
  });
});

describe('verifySignatures', () => {
  it('returns an empty list for an unsigned PDF', async () => {
    expect(await verifySignatures(unsignedBytes)).toEqual([]);
  });

  it.skipIf(!opensslAvailable)('verifies a freshly signed PDF as intact', async () => {
    const results = await verifySignatures(signedBytes);
    expect(results).toHaveLength(1);
    const sig = results[0];
    expect(sig.intact).toBe(true);
    expect(sig.error).toBeNull();
    expect(sig.signer).toContain('Test Signer');
    expect(sig.selfSigned).toBe(true);
    expect(sig.certValidFrom).toBeTruthy();
    expect(sig.certValidUntil).toBeTruthy();
  });

  it.skipIf(!opensslAvailable)('detects tampering inside the signed content', async () => {
    const tampered = new Uint8Array(signedBytes);
    tampered[50] = tampered[50] ^ 0xff;
    const results = await verifySignatures(tampered);
    expect(results).toHaveLength(1);
    expect(results[0].intact).toBe(false);
    expect(results[0].error).toBeTruthy();
  });

  it.skipIf(!opensslAvailable)('stays intact but reports partial coverage when content was appended', async () => {
    const appended = new Uint8Array(signedBytes.length + 64);
    appended.set(signedBytes);
    appended.set(new TextEncoder().encode('\n% appended later\n'), signedBytes.length);
    const results = await verifySignatures(appended);
    expect(results).toHaveLength(1);
    expect(results[0].intact).toBe(true);
    expect(results[0].coversWholeDocument).toBe(false);
  });

  it.skipIf(!opensslAvailable)('reports coverage of the whole document for a fresh signature', async () => {
    const results = await verifySignatures(signedBytes);
    expect(results[0].coversWholeDocument).toBe(true);
  });
});
