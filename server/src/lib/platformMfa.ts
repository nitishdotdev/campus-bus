import type { Queryable } from '../db.js';
import { withTransaction } from '../db.js';
import { auditPlatform } from './audit.js';
import { hashRecoveryCode, generateRecoveryCodes, openSecret, sealSecret } from './mfaSecrets.js';
import { revokeAllUserSessions, randomToken, sha256 } from './sessions.js';
import { base32Encode, generateTotpSecret, matchTotp, otpauthUri } from './totp.js';

export const CHALLENGE_TTL_MS = 5 * 60_000;
export const CHALLENGE_MAX_ATTEMPTS = 5;

export type ChallengePurpose = 'enroll' | 'verify';

export interface EnrollmentDetails {
  /** Shown once, so the administrator can type it into an authenticator app. Never logged or stored in clear. */
  manualKey: string;
  otpauthUri: string;
}

export interface ChallengeStart {
  token: string;
  purpose: ChallengePurpose;
  expiresAt: Date;
  enrollment?: EnrollmentDetails;
}

export type FailureReason = 'CHALLENGE_INVALID' | 'CHALLENGE_EXHAUSTED' | 'INVALID_CODE' | 'CODE_REUSED' | 'INVALID_RECOVERY_CODE';

export type ChallengeOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; reason: FailureReason; attemptsLeft?: number };

/** Whether the account already has a verified authenticator. Read inside callers' transactions where it matters. */
export async function hasVerifiedFactor(db: Queryable, userId: number): Promise<boolean> {
  const { rows } = await db.query<{ ok: boolean }>(
    'SELECT (verified_at IS NOT NULL) AS ok FROM platform_mfa_factors WHERE user_id = $1',
    [userId]
  );
  return rows[0]?.ok === true;
}

async function createChallenge(client: Queryable, userId: number, purpose: ChallengePurpose, now: Date): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken();
  const expiresAt = new Date(now.getTime() + CHALLENGE_TTL_MS);
  await client.query(
    'INSERT INTO platform_mfa_challenges (token_hash, user_id, purpose, expires_at) VALUES ($1, $2, $3, $4)',
    [sha256(token), userId, purpose, expiresAt]
  );
  return { token, expiresAt };
}

/**
 * Called after the password step has succeeded. Returns a challenge that is not a session.
 * If the account has no verified authenticator, it begins enrollment with a fresh secret.
 * A verified authenticator is never replaced here. Enrollment cannot overwrite verified MFA.
 */
export async function beginChallenge(
  client: Queryable,
  key: Buffer,
  user: { id: number; email: string },
  now: Date
): Promise<ChallengeStart> {
  const { rows: [factor] } = await client.query<{ verified: boolean }>(
    'SELECT (verified_at IS NOT NULL) AS verified FROM platform_mfa_factors WHERE user_id = $1 FOR UPDATE',
    [user.id]
  );
  if (factor?.verified) {
    const challenge = await createChallenge(client, user.id, 'verify', now);
    return { ...challenge, purpose: 'verify' };
  }
  const secret = generateTotpSecret();
  await client.query(
    `INSERT INTO platform_mfa_factors (user_id, secret_sealed) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE
       SET secret_sealed = EXCLUDED.secret_sealed, last_used_step = NULL, verified_at = NULL, updated_at = now()
       WHERE platform_mfa_factors.verified_at IS NULL`,
    [user.id, sealSecret(key, secret)]
  );
  // A new enrollment invalidates any earlier, unfinished enrollment challenge.
  await client.query("DELETE FROM platform_mfa_challenges WHERE user_id = $1 AND purpose = 'enroll' AND consumed_at IS NULL", [user.id]);
  const challenge = await createChallenge(client, user.id, 'enroll', now);
  return {
    ...challenge,
    purpose: 'enroll',
    enrollment: { manualKey: base32Encode(secret), otpauthUri: otpauthUri(secret, user.email) }
  };
}

interface LockedChallenge {
  user_id: number;
  purpose: ChallengePurpose;
  attempts: number;
  expires_at: Date;
  consumed_at: Date | null;
}

/**
 * Locks the challenge, checks it is live, and records a failed attempt in the same transaction.
 * Failures return a value rather than throwing, so the attempt counter is committed.
 */
async function lockChallenge(client: Queryable, tokenHash: string): Promise<{ challenge?: LockedChallenge; reason?: FailureReason; attemptsLeft?: number }> {
  const { rows: [ch] } = await client.query<LockedChallenge & { now: Date }>(
    `SELECT user_id, purpose, attempts, expires_at, consumed_at, now() AS now
       FROM platform_mfa_challenges WHERE token_hash = $1 FOR UPDATE`,
    [tokenHash]
  );
  if (!ch || ch.consumed_at !== null || ch.expires_at.getTime() <= ch.now.getTime()) return { reason: 'CHALLENGE_INVALID' };
  if (ch.attempts >= CHALLENGE_MAX_ATTEMPTS) {
    await client.query('UPDATE platform_mfa_challenges SET consumed_at = now() WHERE token_hash = $1', [tokenHash]);
    return { reason: 'CHALLENGE_EXHAUSTED' };
  }
  return { challenge: ch };
}

async function recordFailure(client: Queryable, tokenHash: string, userId: number, reason: FailureReason): Promise<number> {
  const { rows: [row] } = await client.query<{ attempts: number }>(
    'UPDATE platform_mfa_challenges SET attempts = attempts + 1 WHERE token_hash = $1 RETURNING attempts',
    [tokenHash]
  );
  const attempts = row?.attempts ?? CHALLENGE_MAX_ATTEMPTS;
  await auditPlatform(client, userId, 'platform.mfa_failed', 'user', userId, { reason, attemptsLeft: Math.max(0, CHALLENGE_MAX_ATTEMPTS - attempts) });
  return Math.max(0, CHALLENGE_MAX_ATTEMPTS - attempts);
}

/** Checks a TOTP code for a live challenge. onSuccess runs in the same transaction, so the session and the consumed challenge commit together. */
export async function completeWithCode<T>(
  db: Queryable,
  key: Buffer,
  token: string,
  code: string,
  now: Date,
  onSuccess: (client: Queryable, userId: number, purpose: ChallengePurpose) => Promise<T>
): Promise<ChallengeOutcome<T>> {
  const tokenHash = sha256(token);
  return withTransaction(db, async (client) => {
    const locked = await lockChallenge(client, tokenHash);
    if (!locked.challenge) return { ok: false as const, reason: locked.reason! };
    const ch = locked.challenge;
    const { rows: [factor] } = await client.query<{ secret_sealed: string; verified_at: Date | null; last_used_step: number | null }>(
      'SELECT secret_sealed, verified_at, last_used_step FROM platform_mfa_factors WHERE user_id = $1 FOR UPDATE',
      [ch.user_id]
    );
    const shapeMatches = factor && (ch.purpose === 'verify' ? factor.verified_at !== null : factor.verified_at === null);
    if (!factor || !shapeMatches) return { ok: false as const, reason: 'CHALLENGE_INVALID' as const };

    const step = matchTotp(openSecret(key, factor.secret_sealed), code, now.getTime());
    if (step === null) {
      return { ok: false as const, reason: 'INVALID_CODE' as const, attemptsLeft: await recordFailure(client, tokenHash, ch.user_id, 'INVALID_CODE') };
    }
    // Replay: a step at or before the last accepted one is refused, even if the code is correct.
    if (factor.last_used_step !== null && step <= factor.last_used_step) {
      return { ok: false as const, reason: 'CODE_REUSED' as const, attemptsLeft: await recordFailure(client, tokenHash, ch.user_id, 'CODE_REUSED') };
    }
    const advanced = await client.query(
      `UPDATE platform_mfa_factors
          SET last_used_step = $2, verified_at = COALESCE(verified_at, now()), updated_at = now()
        WHERE user_id = $1 AND (last_used_step IS NULL OR last_used_step < $2)`,
      [ch.user_id, step]
    );
    if (advanced.rowCount !== 1) return { ok: false as const, reason: 'CODE_REUSED' as const };
    const consumed = await client.query('UPDATE platform_mfa_challenges SET consumed_at = now() WHERE token_hash = $1 AND consumed_at IS NULL', [tokenHash]);
    if (consumed.rowCount !== 1) return { ok: false as const, reason: 'CHALLENGE_INVALID' as const };
    const value = await onSuccess(client, ch.user_id, ch.purpose);
    return { ok: true as const, value };
  });
}

/**
 * Uses one recovery code. A correct code is single-use, and it resets the authenticator so the next
 * sign-in enrolls a new one. All other sessions for the account are revoked.
 */
export async function completeWithRecoveryCode<T>(
  db: Queryable,
  key: Buffer,
  token: string,
  code: string,
  onSuccess: (client: Queryable, userId: number) => Promise<T>
): Promise<ChallengeOutcome<T>> {
  const tokenHash = sha256(token);
  return withTransaction(db, async (client) => {
    const locked = await lockChallenge(client, tokenHash);
    if (!locked.challenge) return { ok: false as const, reason: locked.reason! };
    const ch = locked.challenge;
    if (ch.purpose !== 'verify') return { ok: false as const, reason: 'CHALLENGE_INVALID' as const };

    const used = await client.query(
      'UPDATE platform_recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL',
      [ch.user_id, hashRecoveryCode(key, code)]
    );
    if (used.rowCount !== 1) {
      return { ok: false as const, reason: 'INVALID_RECOVERY_CODE' as const, attemptsLeft: await recordFailure(client, tokenHash, ch.user_id, 'INVALID_RECOVERY_CODE') };
    }
    await client.query('UPDATE platform_mfa_factors SET verified_at = NULL, last_used_step = NULL, updated_at = now() WHERE user_id = $1', [ch.user_id]);
    await client.query('DELETE FROM platform_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [ch.user_id]);
    const revoked = await revokeAllUserSessions(client, ch.user_id);
    await auditPlatform(client, ch.user_id, 'platform.recovery_code_used', 'user', ch.user_id, { revokedSessions: revoked, factorReset: true });
    const consumed = await client.query('UPDATE platform_mfa_challenges SET consumed_at = now() WHERE token_hash = $1 AND consumed_at IS NULL', [tokenHash]);
    if (consumed.rowCount !== 1) return { ok: false as const, reason: 'CHALLENGE_INVALID' as const };
    const value = await onSuccess(client, ch.user_id);
    return { ok: true as const, value };
  });
}

/** Issues a new set of recovery codes, replacing any unused ones. Returns the plain codes exactly once. */
export async function regenerateRecoveryCodes(db: Queryable, key: Buffer, userId: number): Promise<string[]> {
  const codes = generateRecoveryCodes();
  await withTransaction(db, async (client) => {
    await client.query('DELETE FROM platform_recovery_codes WHERE user_id = $1', [userId]);
    for (const code of codes) {
      await client.query('INSERT INTO platform_recovery_codes (user_id, code_hash) VALUES ($1, $2)', [userId, hashRecoveryCode(key, code)]);
    }
    await auditPlatform(client, userId, 'platform.recovery_codes_regenerated', 'user', userId, { count: codes.length });
  });
  return codes;
}

/** Stores the codes from a completed enrollment, inside the enrollment transaction. */
export async function storeRecoveryCodes(client: Queryable, key: Buffer, userId: number): Promise<string[]> {
  const codes = generateRecoveryCodes();
  await client.query('DELETE FROM platform_recovery_codes WHERE user_id = $1', [userId]);
  for (const code of codes) {
    await client.query('INSERT INTO platform_recovery_codes (user_id, code_hash) VALUES ($1, $2)', [userId, hashRecoveryCode(key, code)]);
  }
  return codes;
}

/**
 * Step-up for sensitive platform actions: a current authenticator code, with the same replay guard as
 * sign-in. It does not issue a session. The caller records the re-entry on its own session.
 */
export async function verifyStepUpCode(db: Queryable, key: Buffer, userId: number, code: string, now: Date): Promise<boolean> {
  return withTransaction(db, async (client) => {
    const { rows: [factor] } = await client.query<{ secret_sealed: string; verified_at: Date | null; last_used_step: number | null }>(
      'SELECT secret_sealed, verified_at, last_used_step FROM platform_mfa_factors WHERE user_id = $1 FOR UPDATE',
      [userId]
    );
    if (!factor || factor.verified_at === null) return false;
    const step = matchTotp(openSecret(key, factor.secret_sealed), code, now.getTime());
    if (step === null || (factor.last_used_step !== null && step <= factor.last_used_step)) {
      await auditPlatform(client, userId, 'platform.step_up_failed', 'user', userId, {});
      return false;
    }
    await client.query('UPDATE platform_mfa_factors SET last_used_step = $2, updated_at = now() WHERE user_id = $1', [userId, step]);
    return true;
  });
}

/** Operator recovery: removes the authenticator and codes, and signs out every session. Caller audits the operator action. */
export async function resetFactor(db: Queryable, userId: number): Promise<number> {
  return withTransaction(db, async (client) => {
    await client.query('DELETE FROM platform_recovery_codes WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM platform_mfa_challenges WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM platform_mfa_factors WHERE user_id = $1', [userId]);
    return revokeAllUserSessions(client, userId);
  });
}
