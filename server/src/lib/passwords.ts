import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

type ScryptAsync = (password: string, salt: Buffer, keylen: number, options: ScryptOptions) => Promise<Buffer>;
interface ScryptOptions {
  N: number;
  r: number;
  p: number;
  maxmem: number;
}

const scrypt = promisify(scryptCb) as unknown as ScryptAsync;
const PARAMS: ScryptOptions = { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_LEN = 64;

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

/** Returns "scrypt$N$r$p$salt$hash". Salt is random per password. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEY_LEN, PARAMS);
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const options: ScryptOptions = {
    N: Number(parts[1]),
    r: Number(parts[2]),
    p: Number(parts[3]),
    maxmem: 64 * 1024 * 1024
  };
  const salt = Buffer.from(parts[4] ?? '', 'base64');
  const expected = Buffer.from(parts[5] ?? '', 'base64');
  const actual = await scrypt(password, salt, expected.length, options);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Used to spend the same CPU time on unknown emails, so login timing does not reveal accounts.
const dummyHashPromise = hashPassword('timing-equaliser-not-a-real-password');
export async function burnPasswordTime(password: string): Promise<void> {
  await verifyPassword(password, await dummyHashPromise);
}

// Unambiguous characters only (no 0/O, 1/l/I) so a temporary password can be read aloud.
const TEMP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

/** A random temporary password of 16 characters (about 94 bits). Shown once; never stored in clear. */
export function generateTemporaryPassword(length = 16): string {
  let out = '';
  while (out.length < length) {
    const b = randomBytes(1)[0]!;
    // Rejection sampling avoids modulo bias: 62 * 4 = 248, so bytes 248..255 are discarded.
    if (b < 248) out += TEMP_ALPHABET[b % TEMP_ALPHABET.length];
  }
  return out;
}
