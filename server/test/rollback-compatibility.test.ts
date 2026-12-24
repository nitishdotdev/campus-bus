import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { migrate, migrationsDir } from '../src/cli/migrate.js';
import { randomToken, sha256 } from '../src/lib/sessions.js';
import { consumeSocketTicket, issueSocketTicket, validSocketTicket } from '../src/lib/socketTickets.js';

// Disposable database only. Never point this suite at production.
const BASE = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const DB_NAME = 'campusbus_rollback_test';
const url = new URL(BASE);
url.pathname = `/${DB_NAME}`;
const DATABASE_URL = url.toString();
const maintenance = new URL(BASE);
maintenance.pathname = '/postgres';
const ORIGIN = 'https://mycampusbus.vercel.app';

const PRE_REMEDIATION_MIGRATIONS = [
  '001_init.sql', '002_password_recovery.sql', '003_socket_tickets.sql', '004_college_ownership.sql',
  '005_college_query_boundary.sql', '006_trip_occupancy.sql', '007_saved_routes.sql', '008_boarding_preferences.sql',
  '009_trip_chat.sql', '010_announcement_reads.sql', '011_fleet_and_scheduled_trips.sql',
  '012_service_notices.sql', '013_notification_preferences.sql', '014_college_transport_settings.sql'
];

// Socket-ticket statements copied verbatim from the previous production backend (commit d196249,
// server/src/lib/socketTickets.ts). They do not reference college_id.
const LEGACY_ISSUE_SQL = `INSERT INTO socket_tickets (ticket_hash, session_token_hash, origin, expires_at)
     SELECT $1, s.token_hash, $3, LEAST(s.expires_at, now() + interval '60 seconds')
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $2 AND s.revoked_at IS NULL AND s.expires_at > now()
       AND u.status = 'active' AND NOT u.must_change_password`;
const LEGACY_CONSUME_SQL = `DELETE FROM socket_tickets t
     USING sessions s, users u
     WHERE t.ticket_hash = $1 AND t.origin = $2 AND t.expires_at > now()
       AND t.session_token_hash = s.token_hash AND s.revoked_at IS NULL AND s.expires_at > now()
       AND s.user_id = u.id AND u.status = 'active' AND NOT u.must_change_password
     RETURNING s.token_hash, s.user_id, u.college_id, u.role, s.expires_at`;

let pool: pg.Pool;
let legacyDir: string;
let collegeA: number;
let collegeB: number;

async function resetDatabase(): Promise<void> {
  const admin = new pg.Client({ connectionString: maintenance.toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${DB_NAME}`);
  await admin.end();
}

async function legacyIssue(sessionHash: string): Promise<string | null> {
  const ticket = randomToken();
  const result = await pool.query(LEGACY_ISSUE_SQL, [sha256(ticket), sessionHash, ORIGIN]);
  return result.rowCount === 1 ? ticket : null;
}

async function legacyConsume(ticket: string): Promise<{ user_id: number; college_id: number | null } | undefined> {
  const result = await pool.query(LEGACY_CONSUME_SQL, [sha256(ticket), ORIGIN]);
  return result.rows[0];
}

async function newUser(email: string, college: number): Promise<{ id: number; hash: string }> {
  const id = (
    await pool.query<{ id: number }>(
      "INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, $1, 'student', 'unused-test-hash', $2) RETURNING id",
      [email, college]
    )
  ).rows[0]!.id;
  // Written the way the previous backend wrote sessions. This schema predates migration 017, so the
  // current createSession (which inserts the scope column) must not be used here.
  const token = randomToken();
  await pool.query('INSERT INTO sessions (token_hash, csrf_token, user_id, expires_at) VALUES ($1, $2, $3, $4)', [
    sha256(token),
    randomToken(),
    id,
    new Date(Date.now() + 60 * 60 * 1000)
  ]);
  return { id, hash: sha256(token) };
}

async function ticketRow(ticket: string): Promise<{ college_id: number | null } | undefined> {
  return (
    await pool.query<{ college_id: number | null }>('SELECT college_id FROM socket_tickets WHERE ticket_hash = $1', [sha256(ticket)])
  ).rows[0];
}

describe('rollback compatibility for migration 015', () => {
  let studentA: { id: number; hash: string };
  let studentB: { id: number; hash: string };
  let preMigrationTicket: string;

  beforeAll(async () => {
    await resetDatabase();
    pool = new pg.Pool({ connectionString: DATABASE_URL, max: 10 });
    legacyDir = await mkdtemp(path.join(tmpdir(), 'cb-rollback-'));
    await mkdir(legacyDir, { recursive: true });
    for (const file of PRE_REMEDIATION_MIGRATIONS) await copyFile(path.join(migrationsDir, file), path.join(legacyDir, file));
  });

  afterAll(async () => {
    await pool?.end();
    await rm(legacyDir, { recursive: true, force: true });
    const admin = new pg.Client({ connectionString: maintenance.toString() });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    await admin.end();
  });

  it('1-2: the pre-remediation schema is initialised and the previous backend issues tickets', async () => {
    expect(await migrate(DATABASE_URL, false, () => undefined, legacyDir)).toEqual(PRE_REMEDIATION_MIGRATIONS);
    collegeA = (await pool.query<{ id: number }>("SELECT id FROM colleges WHERE slug = 'existing-campus'")).rows[0]!.id;
    collegeB = (await pool.query<{ id: number }>("INSERT INTO colleges (slug, name) VALUES ('other-campus', 'Other campus') RETURNING id")).rows[0]!.id;
    studentA = await newUser('student-a@rollback.test', collegeA);
    studentB = await newUser('student-b@rollback.test', collegeB);
    preMigrationTicket = (await legacyIssue(studentA.hash))!;
    expect(preMigrationTicket).toBeTruthy();
  });

  it('3: migrations 015 and 016 apply; 015 adds a nullable college_id and clears pre-cutover tickets; 016 adds an additive table', async () => {
    // 017 and 018 are additive: sessions default to college scope, and the MFA tables are never named by the previous backend.
    // 020 is additive: new college status columns default to 'active', and the tenant colleges view gains those columns.
    expect(await migrate(DATABASE_URL, false, () => undefined)).toEqual([
      '015_socket_ticket_college.sql',
      '016_driver_notifications.sql',
      '017_platform_admins.sql',
      '018_platform_mfa.sql',
      '019_platform_enrollment_authorizations.sql',
      '020_college_lifecycle.sql',
      '021_trip_end_reason.sql',
      '022_platform_session_timeouts.sql',
      '023_audit_entity_history.sql',
      '024_platform_operation_attribution.sql',
      '025_account_password_links.sql',
      // 026 is additive: nullable archive columns (archived_at, archived_by) and recreated tenant views.
      '026_admin_archival.sql', '027_public_student_enrollment.sql', '028_driver_assignment_acknowledgement.sql', '029_password_recovery.sql', '030_trip_stop_departure.sql', '031_feedback.sql', '032_meaningful_activity.sql', '033_analytics_consent.sql', '034_founder_report_schedule.sql', '035_analytics_feature_usage.sql', '036_analytics_campaign_attribution.sql', '037_analytics_exclusions.sql',
      '038_trip_stop_arrivals.sql', '039_segment_eligibility.sql', '040_live_bus_projection.sql', '041_eta_history_epochs.sql', '042_eta_least_privilege_and_perf.sql', '043_membership_transfers.sql', '044_runtime_boundary.sql', '045_login_bound_tenants.sql'
    ]);
    // Legacy inserts and pre-027 users/colleges do not gain public enrollment or invented verification data.
    expect((await pool.query('SELECT DISTINCT public_student_enrollment FROM colleges')).rows).toEqual([{ public_student_enrollment:false }]);
    expect((await pool.query('SELECT DISTINCT student_enrollment_method FROM users')).rows).toEqual([{ student_enrollment_method:null }]);
    // 016 is additive: the table exists and the previous backend, which never names it, is unaffected.
    const table = await pool.query("SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'driver_notifications' AND table_type = 'BASE TABLE'");
    expect(table.rowCount).toBe(1);
    const column = (
      await pool.query<{ is_nullable: string }>(
        "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'socket_tickets' AND column_name = 'college_id'"
      )
    ).rows[0];
    expect(column?.is_nullable).toBe('YES');
    const index = await pool.query("SELECT 1 FROM pg_indexes WHERE indexname = 'socket_tickets_college_idx'");
    expect(index.rowCount).toBe(1);
    expect(await ticketRow(preMigrationTicket)).toBeUndefined();
  });

  it('4: the previous backend still issues and redeems tickets after 015', async () => {
    const ticket = await legacyIssue(studentA.hash);
    expect(ticket).toBeTruthy();
    expect(await ticketRow(ticket!)).toEqual({ college_id: null });
    const redeemed = await legacyConsume(ticket!);
    expect(redeemed).toEqual(expect.objectContaining({ user_id: studentA.id, college_id: collegeA }));
  });

  it('5-6: the new backend issues college-bound tickets and redeems them', async () => {
    const ticket = await issueSocketTicket(pool, studentA.hash, ORIGIN);
    expect(ticket && validSocketTicket(ticket)).toBe(true);
    expect(await ticketRow(ticket!)).toEqual({ college_id: collegeA });
    const session = await consumeSocketTicket(pool, ticket!, ORIGIN);
    expect(session).toEqual(expect.objectContaining({ user_id: studentA.id, college_id: collegeA }));
  });

  it('7: rejects null-college tickets and cross-college tickets', async () => {
    const nullCollege = (await legacyIssue(studentA.hash))!;
    expect(nullCollege).toBeTruthy();
    expect(await consumeSocketTicket(pool, nullCollege, ORIGIN)).toBeUndefined();

    const reassigned = (await issueSocketTicket(pool, studentA.hash, ORIGIN))!;
    await pool.query('UPDATE socket_tickets SET college_id = $1 WHERE ticket_hash = $2', [collegeB, sha256(reassigned)]);
    expect(await consumeSocketTicket(pool, reassigned, ORIGIN)).toBeUndefined();

    const movedUser = await newUser('moved@rollback.test', collegeA);
    const staleCollege = (await issueSocketTicket(pool, movedUser.hash, ORIGIN))!;
    await pool.query('UPDATE users SET college_id = $1 WHERE id = $2', [collegeB, movedUser.id]);
    expect(await consumeSocketTicket(pool, staleCollege, ORIGIN)).toBeUndefined();
  });

  it('rejects expired, reused, invalid and wrong-origin tickets, and keeps a wrong-origin attempt from consuming the ticket', async () => {
    const expired = (await issueSocketTicket(pool, studentB.hash, ORIGIN))!;
    await pool.query("UPDATE socket_tickets SET expires_at = now() - interval '1 second' WHERE ticket_hash = $1", [sha256(expired)]);
    expect(await consumeSocketTicket(pool, expired, ORIGIN)).toBeUndefined();

    const reused = (await issueSocketTicket(pool, studentB.hash, ORIGIN))!;
    expect(await consumeSocketTicket(pool, reused, ORIGIN)).toBeDefined();
    expect(await consumeSocketTicket(pool, reused, ORIGIN)).toBeUndefined();

    expect(await consumeSocketTicket(pool, randomToken(), ORIGIN)).toBeUndefined();

    const wrongOrigin = (await issueSocketTicket(pool, studentB.hash, ORIGIN))!;
    expect(await consumeSocketTicket(pool, wrongOrigin, 'https://evil.example')).toBeUndefined();
    expect(await consumeSocketTicket(pool, wrongOrigin, ORIGIN)).toBeDefined();
  });

  it('redeems a ticket exactly once under concurrent attempts', async () => {
    const ticket = (await issueSocketTicket(pool, studentA.hash, ORIGIN))!;
    const results = await Promise.all([1, 2, 3, 4].map(() => consumeSocketTicket(pool, ticket, ORIGIN)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('a revoked session cannot redeem a ticket', async () => {
    const ticket = (await issueSocketTicket(pool, studentB.hash, ORIGIN))!;
    await pool.query('UPDATE sessions SET revoked_at = now() WHERE token_hash = $1', [studentB.hash]);
    expect(await consumeSocketTicket(pool, ticket, ORIGIN)).toBeUndefined();
  });

  it('8-9: rolling back to the previous backend works without restoring the database', async () => {
    const ticket = await legacyIssue(studentA.hash);
    expect(ticket).toBeTruthy();
    expect(await legacyConsume(ticket!)).toEqual(expect.objectContaining({ user_id: studentA.id }));
  });

  it('10: redeploying the new backend restores college-bound redemption and keeps rejecting legacy tickets', async () => {
    const legacy = await legacyIssue(studentA.hash);
    expect(legacy).toBeTruthy();
    expect(await consumeSocketTicket(pool, legacy!, ORIGIN)).toBeUndefined();
    const ticket = (await issueSocketTicket(pool, studentA.hash, ORIGIN))!;
    expect(await consumeSocketTicket(pool, ticket, ORIGIN)).toEqual(expect.objectContaining({ college_id: collegeA }));
  });
});
