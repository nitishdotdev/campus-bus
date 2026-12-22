# Backup and restore

## What is covered

| Procedure | Verified here | How to run |
|---|---|---|
| `scripts/db-backup.mjs`: custom-format dump of the whole database | Yes, on local PostgreSQL 16 | `npm run db:backup -- backups/campusbus-YYYY-MM-DD.dump` |
| `scripts/db-restore.mjs`: restore into a database, with confirmation | Yes, on local PostgreSQL 16 | `npm run db:restore -- backups/<file>.dump --yes` |
| Automated recovery drill | Yes (passes) | `npm run verify:recovery` |
| Neon point-in-time restore and branches | **Not verified** (no Neon access) | Neon console |

## Requirements

- PostgreSQL 16 client tools (`pg_dump`, `pg_restore`) on `PATH`. Use a version that matches the server; a newer client can read an older server, not the reverse.
- `DATABASE_URL` in the environment or `.env`. For Neon, the URL includes `sslmode=require`, or set `DATABASE_SSL=require`.

## Take a backup

```bash
# Local or Render shell. The file name must not exist yet; the script refuses to overwrite.
npm run db:backup -- backups/campusbus-$(date +%Y-%m-%d).dump
```

The dump is compressed and includes all tables, the migration history and every password hash. **Treat it as secret**: keep it encrypted, do not commit it, and limit who can read it. Each backup contains personal data (names, emails, telemetry), so the retention period must match the institution's policy.

## Restore

Restoring replaces existing objects with the same names. The script requires `--yes`.

```bash
# 1. Restore into a NEW, EMPTY database first, and check it.
DATABASE_URL=postgres://.../campusbus_restore_check npm run db:restore -- backups/<file>.dump --yes
DATABASE_URL=postgres://.../campusbus_restore_check npm run db:migrate   # should report "schema is up to date"

# 2. Only then, if the replacement is required, restore into production with a plan:
#    stop the service or put it into maintenance, take a fresh backup of the current state first,
#    restore, run db:migrate, check /api/ready, sign in as an administrator, then reopen.
npm run db:restore -- backups/<file>.dump --yes
```

The restore step exits non-zero if the archive is damaged or is not a CampusBus dump. Nothing is changed in that case.

## Recovery drill (automated)

`npm run verify:recovery` builds a source database from the migrations and the demo seed, backs it up with the scripts, and checks:

1. The script refuses to overwrite an existing backup file.
2. A restore without `--yes` is refused.
3. A file that is not an archive is rejected.
4. The restore into an empty database reproduces the row count and content fingerprint of every table (44 tables through migration `042_eta_least_privilege_and_perf.sql`).
5. A same-count content change is detected and rolled back.
6. The restored schema is migration-current.
7. A second restore onto a populated database also matches.

It drops only the two databases it creates. It never reads `DATABASE_URL`. It runs in CI on every change.

## Migration recovery

Migrations are transactional. A failing migration is rolled back in full, and no later migration runs. `npm test` includes a test that proves this with a deliberately broken migration, and a test that two concurrent migrators apply each migration exactly once.

## Limits of this procedure

- The dump is a point-in-time snapshot. Changes after it are lost on restore.
- Restoring does not restore Render environment variables or secrets; re-enter them from the password manager.
- Restoring an old backup brings back old password hashes. Users whose passwords changed since the backup will need to use the old password again, and an administrator should check active accounts after any restore.
