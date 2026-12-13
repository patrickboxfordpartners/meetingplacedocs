import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDF } from '@libpdf/core';
import { signPdf, type SignSpec } from '../src/lib/signing';

/**
 * Signing tests run against a freshly generated throwaway certificate, so
 * nothing certificate-bearing is ever committed to the repo. If openssl is
 * unavailable the suite is skipped with a clear message.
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
let fixtureBytes: Uint8Array;
let p12Bytes: Uint8Array;

beforeAll(async () => {
  if (!opensslAvailable) return;

  workDir = mkdtempSync(join(tmpdir(), 'pdf-utility-sign-test-'));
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
  pdf.addPage({ width: 612, height: 792 });
  fixtureBytes = await pdf.save();
}, 120_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

async function reload(bytes: Uint8Array) {
  return PDF.load(bytes);
}

function spec(overrides: Partial<SignSpec> = {}): SignSpec {
  return {
    p12Bytes,
    password: TEST_PASSWORD,
    reason: 'Test signing',
    location: 'Test City',
    ...overrides,
  };
}

describe('signPdf', () => {
  it.skipIf(!opensslAvailable)('signs a PDF with a local certificate and loads back as signed', async () => {
    const result = await signPdf(fixtureBytes, spec());

    expect(result.bytes.byteLength).toBeGreaterThan(fixtureBytes.byteLength);
    expect(result.level).toBe('B-B');
    expect(result.signerKeyType).toBe('RSA');
    expect(result.reason).toBe('Test signing');
    expect(result.location).toBe('Test City');

    const reloaded = await reload(result.bytes);
    expect(reloaded.getPageCount()).toBe(2);

    const form = await reloaded.getForm();
    const signed = form?.getSignatureFields().filter((f) => f.isSigned()) ?? [];
    expect(signed.length).toBe(1);
  }, 30_000);

  it.skipIf(!opensslAvailable)('rejects a wrong password with a readable error', async () => {
    await expect(signPdf(fixtureBytes, spec({ password: 'wrong-password' }))).rejects.toThrow(
      /Could not read the signing certificate/
    );
  }, 30_000);

  it.skipIf(!opensslAvailable)('rejects a non-PKCS12 input with a readable error', async () => {
    await expect(signPdf(fixtureBytes, spec({ p12Bytes: new TextEncoder().encode('not a certificate') }))).rejects.toThrow(
      /Could not read the signing certificate/
    );
  }, 30_000);

  it.skipIf(!opensslAvailable)('rejects an unreachable timestamp authority with a readable error', async () => {
    await expect(
      signPdf(fixtureBytes, spec({ tsaUrl: 'http://127.0.0.1:1/tsr' }))
    ).rejects.toThrow(/Timestamp authority|Could not sign|signature|timestamp/i);
  }, 30_000);

  it.skipIf(!opensslAvailable)('rejects an empty certificate bytes buffer', async () => {
    await expect(signPdf(fixtureBytes, spec({ p12Bytes: new Uint8Array(0) }))).rejects.toThrow(
      /certificate file is empty/i
    );
  });

  it.skipIf(!opensslAvailable)('rejects a malformed timestamp authority URL', async () => {
    await expect(signPdf(fixtureBytes, spec({ tsaUrl: 'not-a-url' }))).rejects.toThrow(
      /Timestamp authority URL must start with/i
    );
  });
});
