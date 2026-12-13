import { describe, it, expect } from 'vitest';
import { validateSendInput, isValidEmail } from '../src/lib/outbound/validate';
import { LIMITS } from '../src/lib/limits';

const SESSION = '11111111-2222-4333-8444-555555555555';

function validInput() {
  return {
    recipientEmail: 'recipient@example.com',
    senderEmail: 'sender@example.com',
    message: 'Please sign',
    sessionId: SESSION,
    provider: 'postmark',
    providerFields: { serverToken: 'token-abc-123-456-789-0123', fromEmail: 'you@example.com' },
    pageCount: 3,
    documentPath: `outbound/${SESSION}/document.pdf`,
  };
}

describe('isValidEmail', () => {
  it('accepts plain addresses', () => {
    expect(isValidEmail('a@b.co')).toBe(true);
    expect(isValidEmail('user.name+tag@sub.domain.org')).toBe(true);
  });

  it('rejects malformed addresses', () => {
    expect(isValidEmail('')).toBe(false);
    expect(isValidEmail('not-an-email')).toBe(false);
    expect(isValidEmail('@example.com')).toBe(false);
    expect(isValidEmail('a@b')).toBe(false);
    expect(isValidEmail(42)).toBe(false);
  });
});

describe('validateSendInput', () => {
  it('accepts a well-formed request', () => {
    const result = validateSendInput(validInput());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.sessionId).toBe(SESSION);
  });

  it('rejects a missing or malformed recipient email', () => {
    const bad = { ...validInput(), recipientEmail: 'not-an-email' };
    const result = validateSendInput(bad);
    expect(result.ok).toBe(false);
  });

  it('rejects a missing or malformed sender email', () => {
    const bad = { ...validInput(), senderEmail: 'nope' };
    expect(validateSendInput(bad).ok).toBe(false);
  });

  it('rejects a non-postmark provider', () => {
    const bad = { ...validInput(), provider: 'gmail' };
    expect(validateSendInput(bad).ok).toBe(false);
  });

  it('rejects a too-short or missing server token', () => {
    const short = { ...validInput(), providerFields: { serverToken: 'short', fromEmail: 'you@example.com' } };
    expect(validateSendInput(short).ok).toBe(false);
    const missing = { ...validInput(), providerFields: { fromEmail: 'you@example.com' } };
    expect(validateSendInput(missing).ok).toBe(false);
  });

  it('rejects a non-email From address', () => {
    const bad = { ...validInput(), providerFields: { serverToken: 'token-abc-123-456-789-0123', fromEmail: 'nope' } };
    expect(validateSendInput(bad).ok).toBe(false);
  });

  it('rejects a malformed session id', () => {
    const bad = { ...validInput(), sessionId: 'not-a-uuid' };
    expect(validateSendInput(bad).ok).toBe(false);
  });

  it('rejects a document path that does not embed the session id', () => {
    const other = '99999999-9999-4999-8999-999999999999';
    const bad = { ...validInput(), documentPath: `outbound/${other}/document.pdf` };
    expect(validateSendInput(bad).ok).toBe(false);
  });

  it('rejects a document path outside the outbound convention', () => {
    const bad = { ...validInput(), documentPath: `random/${SESSION}/document.pdf` };
    expect(validateSendInput(bad).ok).toBe(false);
  });

  it('rejects zero pages', () => {
    const bad = { ...validInput(), pageCount: 0 };
    expect(validateSendInput(bad).ok).toBe(false);
  });

  it('rejects a page count over the cap', () => {
    const bad = { ...validInput(), pageCount: LIMITS.maxTotalPages + 1 };
    expect(validateSendInput(bad).ok).toBe(false);
  });

  it('rejects a message over the length cap', () => {
    const bad = { ...validInput(), message: 'x'.repeat(2001) };
    expect(validateSendInput(bad).ok).toBe(false);
  });

  it('rejects non-object input', () => {
    expect(validateSendInput(null).ok).toBe(false);
    expect(validateSendInput('x').ok).toBe(false);
    expect(validateSendInput(42).ok).toBe(false);
  });
});
