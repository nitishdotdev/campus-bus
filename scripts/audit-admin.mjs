import pg from 'pg';

const email = process.env.SMOKE_EMAIL?.trim().toLowerCase();
const connectionString = process.env.CAMPUSBUS_AUDIT_DATABASE_URL;
if (!email || !connectionString) {
  console.error('Set SMOKE_EMAIL and CAMPUSBUS_AUDIT_DATABASE_URL in the GitHub production environment.');
  process.exit(2);
}

try {
  const url = new URL(connectionString);
  url.searchParams.set('sslmode', 'verify-full');
  const db = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 10_000, statement_timeout: 10_000 });
  try {
    await db.connect();
    await db.query('BEGIN READ ONLY');
    const { rows: [admin] } = await db.query(
      'SELECT id, status FROM public.users WHERE email = $1 AND role = $2', [email, 'admin']
    );
    if (!admin) {
      console.error('The configured smoke identity does not match an administrator on this database branch.');
      process.exitCode = 1;
    } else {
      console.log(`The configured identity matches an administrator. Status: ${admin.status === 'disabled' ? 'disabled' : 'active'}.`);
      const { rows } = await db.query(`
        SELECT action, created_at, actor_id IS NOT NULL AS has_actor,
               NULLIF(BTRIM(meta->>'reason'), '') IS NOT NULL AS has_reason
        FROM public.audit_events WHERE entity = 'user' AND entity_id = $1
          AND action IN ('admin.bootstrapped', 'user.active', 'user.disabled')
        ORDER BY created_at DESC, id DESC LIMIT 20`, [String(admin.id)]);
      for (const event of rows) {
        console.log(`${event.created_at.toISOString()} ${event.action}. Actor recorded: ${event.has_actor}. Reason recorded: ${event.has_reason}.`);
      }
      if (!rows.length) console.log('No creation or status-change audit events were recorded for this account.');
    }
    await db.query('ROLLBACK');
  } finally {
    await db.end();
  }
} catch {
  console.error('The read-only audit failed. Check the Neon production binding, TLS settings and SELECT grants.');
  process.exitCode = 1;
}
