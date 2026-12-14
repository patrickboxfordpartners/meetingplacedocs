import { describe, it, expect } from 'vitest';
import { buildMailtoUrl, isPlausibleEmail } from '../src/lib/send';

describe('isPlausibleEmail', () => {
  it('accepts ordinary addresses', () => {
    expect(isPlausibleEmail('client@example.com')).toBe(true);
    expect(isPlausibleEmail('  a.b+c@sub.domain.co.uk ')).toBe(true);
  });

  it('rejects empty and malformed values', () => {
    expect(isPlausibleEmail('')).toBe(false);
    expect(isPlausibleEmail('not-an-email')).toBe(false);
    expect(isPlausibleEmail('a@b')).toBe(false);
    expect(isPlausibleEmail('a b@c.com')).toBe(false);
  });
});

describe('buildMailtoUrl', () => {
  it('percent-encodes recipient, subject, and body', () => {
    const url = buildMailtoUrl({
      to: 'client@example.com',
      subject: 'Signed document: a & b.pdf',
      body: 'Line one\nLine two (100%)',
    });
    expect(url.startsWith('mailto:client%40example.com?')).toBe(true);
    expect(url).toContain('subject=Signed+document%3A+a+%26+b.pdf');
    expect(url).toContain('body=Line+one%0ALine+two+%28100%25%29');
  });

  it('strips header-injection newlines from the recipient', () => {
    const crlf = String.fromCharCode(13, 10);
    const url = buildMailtoUrl({
      to: 'client@example.com' + crlf + 'Bcc: evil@example.com',
      subject: 'x',
      body: 'y',
    });
    // No raw or encoded line breaks survive, so no extra headers can be smuggled in.
    expect(url).not.toMatch(/%0A|%0D/i);
    expect(url).not.toContain(crlf);
    expect(url.startsWith('mailto:client%40example.comBcc')).toBe(true);
  });

  it('collapses newlines in the subject instead of encoding them', () => {
    const url = buildMailtoUrl({
      to: 'a@b.co',
      subject: 'one' + String.fromCharCode(10) + 'two',
      body: 'y',
    });
    expect(url).toContain('subject=one+two');
  });
});
