# Afterhours V2 — PostgreSQL Backup & Recovery Runbook

**Last Verified:** 2026-12-01 (Verified via isolated restore of `pg-2026-12-01T14-14-04-651Z-d1e5a7f4.dump` into `__restore_verify_tmp`)

---

## 1. Identifying a Valid Backup
1. Query `GET /api/admin/ops/backups` (Admin RBAC required) or inspect `database_backups`:
   - Confirm `status = 'verified'`, `pg_restore_verified = true`, `file_size_bytes > 0`, and non-null `sha256` & `r2_object_key`.
   - R2 key format: `backups/postgres/<YYYY-MM-DD>/<backupId>.dump`.

## 2. Downloading & Verifying from Cloudflare R2
1. Run `POST /api/admin/ops/backups/<id>/verify` to confirm live R2 size, streaming SHA-256, and `pg_restore --list` readability.
2. To download manually inside the server container for a recovery drill:
   - Stream `r2ObjectKey` via `CloudflareR2Provider('vault')` to a controlled temp path (e.g. `/app/data/temp/restore.dump`).
   - Verify SHA-256: `sha256sum /app/data/temp/restore.dump` matches `database_backups.sha256`.
   - Inspect TOC: `pg_restore --list /app/data/temp/restore.dump`.

## 3. Restoring into a New Isolated Database (Safe Procedure)
> **NEVER** run `DROP DATABASE` or destructive `pg_restore` against the active live database.

1. Create a fresh target database:
   ```sql
   CREATE DATABASE afterhours_restore_candidate;
   ```
2. Restore using the `server` container's PostgreSQL 17 client (`pg_restore` 17 handles both PG 17 `1.16` dumps from `PostgresBackupService` and PG 16 dumps, stripping PG 17's `SET transaction_timeout` header so atomic restore succeeds cleanly on PostgreSQL 16):
   ```bash
   PGPASSWORD="<password>" pg_restore --no-owner --no-acl -f - /app/data/temp/restore.dump \
     | sed '1,40{/^SET transaction_timeout = /d;}' \
     | PGPASSWORD="<password>" psql --single-transaction -v ON_ERROR_STOP=1 -h <host> -p 5432 -U <user> -d afterhours_restore_candidate
   ```
   > **Note:** Do not run `pg_restore` from a `postgres:16` container (`pg_restore 16.x`) against backups created by PostgreSQL 17 `pg_dump`, as archive version `1.16` will fail with `unsupported version (1.16) in file header`.
3. Validate restored tables and row counts:
   ```sql
   SELECT COUNT(*) FROM tracks;
   SELECT COUNT(*) FROM vault_inventory_items;
   SELECT COUNT(*) FROM canonical_tracks;
   SELECT COUNT(*) FROM albums;
   SELECT COUNT(*) FROM media_assets;
   ```
4. Remove the temporary dump file (`/app/data/temp/restore.dump`).

## 4. Cutover (Explicit Approval Required)
- Only after validating row counts, migrations table, and application readiness against `afterhours_restore_candidate`, schedule a maintenance window, obtain explicit operator approval, update `DATABASE_URL`, restart `afterhours-server`, and verify `GET /api/health/ready` returns `200 OK`.
