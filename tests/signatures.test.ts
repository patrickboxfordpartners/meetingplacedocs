import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDF } from '@libpdf/core';
import { detectSignedSignatureCount } from '../src/lib/signatures';
import { loadSource } from '../src/lib/builder';
import { signPdf } from '../src/lib/signing';

/**
 * Detection runs against a freshly signed throwaway certificate, mirroring
 * signing.test.ts. Without openssl, only the unsigned cases run.
 */

let opensslAvailable = false;
try {
  execSync('openssl version', { stdio: 'ignore' });
  opensslAvailable = true;
} catch {
  opensslAvailable = false;
}

const TEST_PASSWORD = 'test-only-password';

let workDir = '';
let p12Bytes: Uint8Array = new Uint8Array(0);
let plainBytes: Uint8Array = new Uint8Array(0);

beforeAll(async () => {
  if (!opensslAvailable) return;

  workDir = mkdtempSync(join(tmpdir(), 'pdf-utility-sig-detect-'));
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
  pdf.addPage({ width: 612, height: 792 });
  plainBytes = await pdf.save();
}, 120_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('detectSignedSignatureCount', () => {
  it('returns 0 for a plain PDF without a form', async () => {
    expect(await detectSignedSignatureCount(await PDF.load(plainBytes))).toBe(0);
  });

  it('returns 0 for an unsigned signature placeholder', async () => {
    const pdf = PDF.create();
    pdf.addPage({ width: 612, height: 792 });
    pdf.getOrCreateForm().createSignatureField('Sig1');
    const bytes = await pdf.save();
    expect(await detectSignedSignatureCount(await PDF.load(bytes))).toBe(0);
  });

  it.skipIf(!opensslAvailable)(
    'counts the signature on a signed PDF',
    async () => {
      const signed = await signPdf(plainBytes, { p12Bytes, password: TEST_PASSWORD });
      expect(await detectSignedSignatureCount(await PDF.load(signed.bytes))).toBe(1);
    },
    30_000
  );
});

describe('loadSource signature reporting', () => {
  it('reports no signatures for a plain PDF', async () => {
    const source = await loadSource('plain.pdf', plainBytes);
    expect(source.signedSignatureCount).toBeUndefined();
  });

  it.skipIf(!opensslAvailable)(
    'reports the signature count for a signed PDF',
    async () => {
      const signed = await signPdf(plainBytes, { p12Bytes, password: TEST_PASSWORD });
      const source = await loadSource('signed.pdf', signed.bytes);
      expect(source.signedSignatureCount).toBe(1);
    },
    30_000
  );
});
