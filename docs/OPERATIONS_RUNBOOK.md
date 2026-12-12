# CampusBus operations runbook

Use this sequence with the [release checklist](RELEASE_CHECKLIST.md), [deployment guide](DEPLOYMENT.md) and [backup and restoration guide](BACKUP_AND_RESTORE.md). Do not use production student or transport records as test fixtures.

| Signal | First checks | Safe response |
| --- | --- | --- |
| Public site unavailable | Check Vercel deployment state, TLS, and the live frontend revision. | Consult the deployment guide; roll back only to a known compatible release. |
| API unavailable or revision mismatch | Compare frontend HTML revision with both direct and proxied readiness headers; check authorized Render logs and configured backend origin. | Do not route a preview to production as a shortcut. Halt promotion until the frontend/backend pair matches. |
| Database unavailable or migration blocked | Check Render readiness and Neon service status. Check migration status with approved access. | Do not replay migrations ad hoc. Stop promotion and rehearse recovery in isolation. |
| Widespread sign-in errors | Separate ordinary sign-in errors from infrastructure failures. Check cookie/header settings, proxy routing, origin configuration and rate-limit signals. | Use designated test accounts; never reset real credentials to test. |
| Stale bus locations | Check active trip, location permission/accuracy, device connectivity, last accepted telemetry time and WebSocket reconnect. | Do not label a stale location live. Ask the fleet operator to confirm the service by its usual channel. Physical-device guidance is in [GPS acceptance](GPS_REAL_DEVICE_TEST.md). |
| Suspected security incident | Use the [private reporting process](../SECURITY.md); record the observed revision and time, not credentials or private payloads. | Limit access to evidence, contain through authorized controls and evaluate rollback compatibility before acting. |

A rollback must preserve database compatibility and ownership/archival semantics. Do not restore or overwrite a live database without separate authorization and reconciliation of writes since the recovery point. After a release or application rollback, repeat readiness, exact-revision comparison and approved smoke checks.
