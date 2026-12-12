import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { base32Decode, base32Encode, matchTotp, otpauthUri, stepAt, totpAt, TOTP_STEP_S } from '../src/lib/totp.js';
import { generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode, openSecret, parseMfaKey, sealSecret } from '../src/lib/mfaSecrets.js';

// RFC 6238 Appendix B vectors, SHA-1, secret "12345678901234567890". The RFC lists 8 digits; these are the last 6.
const RFC_SECRET = Buffer.from('12345678901234567890', 'ascii');
const RFC_VECTORS: Array<{ t: number; code: string }> = [
  { t: 59, code: '287082' },
  { t: 1111111109, code: '081804' },
  { t: 1111111111, code: '050471' },
  { t: 1234567890, code: '005924' },
  { t: 2000000000, code: '279037' }
];

describe('TOTP (RFC 6238)', () => {
  it('matches the SHA-1 test vectors at each published time', () => {
    for (const { t, code } of RFC_VECTORS) {
      expect(totpAt(RFC_SECRET, Math.floor(t / TOTP_STEP_S))).toBe(code);
    }
  });

  it('maps time to 30-second steps', () => {
    expect(stepAt(59_000)).toBe(1);
    expect(stepAt(59_999)).toBe(1);
    expect(stepAt(60_000)).toBe(2);
  });

  it('accepts the current step and one step either side, and reports which step matched', () => {
    const now = 1_000_000_000_000;
    const current = stepAt(now);
    expect(matchTotp(RFC_SECRET, totpAt(RFC_SECRET, current), now)).toBe(current);
    expect(matchTotp(RFC_SECRET, totpAt(RFC_SECRET, current - 1), now)).toBe(current - 1);
    expect(matchTotp(RFC_SECRET, totpAt(RFC_SECRET, current + 1), now)).toBe(current + 1);
  });

  it('rejects codes two or more steps away, malformed codes and wrong codes', () => {
    const now = 1_000_000_000_000;
    const current = stepAt(now);
    expect(matchTotp(RFC_SECRET, totpAt(RFC_SECRET, current + 2), now)).toBeNull();
    expect(matchTotp(RFC_SECRET, totpAt(RFC_SECRET, current - 2), now)).toBeNull();
    expect(matchTotp(RFC_SECRET, '12345', now)).toBeNull();
    expect(matchTotp(RFC_SECRET, '12345a', now)).toBeNull();
    expect(matchTotp(RFC_SECRET, '      ', now)).toBeNull();
  });

  it('round-trips base32 secrets, using the RFC 4648 alphabet without padding', () => {
    const secret = randomBytes(20);
    const text = base32Encode(secret);
    expect(text).toMatch(/^[A-Z2-7]+$/);
    expect(base32Decode(text).equals(secret)).toBe(true);
    expect(base32Decode(base32Encode(RFC_SECRET)).toString('ascii')).toBe('12345678901234567890');
  });

  it('builds a standard otpauth URI for the account, with the secret and SHA-1 parameters', () => {
    const uri = otpauthUri(RFC_SECRET, 'owner@example.test');
    const url = new URL(uri);
    expect(url.protocol).toBe('otpauth:');
    expect(url.host).toBe('totp');
    expect(url.searchParams.get('secret')).toBe(base32Encode(RFC_SECRET));
    expect(url.searchParams.get('algorithm')).toBe('SHA1');
    expect(url.searchParams.get('digits')).toBe('6');
    expect(url.searchParams.get('period')).toBe('30');
    expect(url.searchParams.get('issuer')).toBe('CampusBus');
  });
});

describe('MFA secret sealing and recovery codes', () => {
  const key = randomBytes(32);

  it('seals and opens a secret, and a tampered or foreign-key ciphertext does not open', () => {
    const secret = randomBytes(20);
    const sealed = sealSecret(key, secret);
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed).not.toContain(base32Encode(secret));
    expect(openSecret(key, sealed).equals(secret)).toBe(true);
    expect(() => openSecret(randomBytes(32), sealed)).toThrow();
    const parts = sealed.split('.');
    const body = Buffer.from(parts[3]!, 'base64url');
    body[0] = body[0]! ^ 0xff;
    const tampered = [...parts.slice(0, 3), body.toString('base64url')].join('.');
    expect(() => openSecret(key, tampered)).toThrow();
  });

  it('gives a different ciphertext for each seal of the same secret', () => {
    const secret = randomBytes(20);
    expect(sealSecret(key, secret)).not.toBe(sealSecret(key, secret));
  });

  it('parses only a 32-byte base64 key', () => {
    expect(parseMfaKey(undefined)).toBeUndefined();
    expect(parseMfaKey(randomBytes(32).toString('base64'))?.length).toBe(32);
    expect(() => parseMfaKey(randomBytes(16).toString('base64'))).toThrow();
  });

  it('generates distinct recovery codes in the expected shape, without ambiguous characters', () => {
    const codes = generateRecoveryCodes(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) {
      expect(c).toMatch(/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
    }
  });

  it('normalises recovery codes so case and separators do not matter, and hashes them under the key', () => {
    expect(normalizeRecoveryCode(' abcde-fghjk ')).toBe(normalizeRecoveryCode('ABCDE FGHJK'));
    const hash = hashRecoveryCode(key, 'ABCDE-FGHJK');
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hashRecoveryCode(key, 'abcde-fghjk')).toBe(hash);
    expect(hashRecoveryCode(randomBytes(32), 'ABCDE-FGHJK')).not.toBe(hash);
  });
});
