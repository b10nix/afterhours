# Afterhours V2 — Public Release Part 3: Production Operations (M7) Report

**Date:** 2026-12-01  
**Environment:** Local Development (`C:\Users\ASUS\Documents\Afterhours\afterhours-v2`)  
**Scope Rule:** Local development only; zero VPS access, zero production deployment, zero data deletion.

---

## 1. Existing Functionality Reused
- **`CloudflareR2Provider` & `StorageService`:** Reused existing R2 client, credentials, `writeFromFile()`, `headObject()`, and `readStream()` without introducing a second R2 client or credential store.
- **`HealthService` & `AudioService`:** Reused PostgreSQL/Local Disk/R2 health checks and `AudioService.getActiveStreamsSnapshot()` for monitoring.
- **`RedisCacheService`:** Extended with `incrementWindow()` and `isRedisConnected()` for rate limiting with automatic in-memory fallback.
- **`AdminLiveOpsSection.tsx` & `AdminOperationsController`:** Extended existing Admin Operations API and Live Ops UI without creating duplicate dashboards.

---

## 2. New Implementations & Files Changed

### Database & Docker
- [database-backup.entity.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/entities/database-backup.entity.ts) & [index.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/entities/index.ts): Additive `DatabaseBackup` entity (`database_backups` table) recording `backupId`, safe `databaseIdentifier` (no credentials), `format`, `status`, `fileSizeBytes`, `sha256`, `pgRestoreVerified`, `pgRestoreEntryCount`, `r2Bucket`, `r2ObjectKey`, `retentionTier`, `protected`, `errorMessage`, and `verifiedAt`.
- [1700000000020-CreateDatabaseBackups.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/migrations/1700000000020-CreateDatabaseBackups.ts): Additive non-destructive migration.
- [Dockerfile](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/Dockerfile): Added `postgresql16-client` (`pg_dump` / `pg_restore`) to runtime image.
- [docker-compose.yml](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/docker-compose.yml): Added local-safe log rotation (`driver: local`, `max-size: '10m'`, `max-file: '3'`) across all 5 services and a `gateway` healthcheck (`wget --spider http://127.0.0.1:80/`).

### PostgreSQL Backup, R2 Upload, Retention & Restore Verification
- [postgres-backup.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/admin/services/postgres-backup.service.ts):
  - Executes `pg_dump -Fc --no-owner --no-acl` into controlled `TEMP_DIR/<backupId>.dump.part` (passes `PGPASSWORD` via child env only; redacts credentials in errors).
  - Verifies non-zero size, computes SHA-256, runs `pg_restore --list`, checks R2 `headObject()` to refuse overwriting existing backups, uploads privately under `backups/postgres/<YYYY-MM-DD>/<backupId>.dump`, verifies R2 size & streaming SHA-256, and refuses silent local fallback when R2 is unconfigured. *(Note: Reuses `r2VaultProvider` bucket with dedicated `backups/postgres/` prefix; a dedicated R2 backup bucket can be configured in production deployment if desired.)*
  - `verifyBackupById()` downloads from R2 to temp `.part`, verifies size, SHA-256, and `pg_restore --list`.
  - `evaluateRetentionPolicy()` evaluates `dailyRetainCount` (7) and `weeklyRetainCount` (4), always protecting active backups, `protected` backups, and the newest verified backup; `autoDeleteEnabled` is locked to `false` in local/unapproved state.

### API Rate Limiting
- [redis-cache.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/providers/cache/redis-cache.service.ts), [rate-limit.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/common/rate-limit/rate-limit.service.ts), [rate-limit.guard.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/common/rate-limit/rate-limit.guard.ts), [app.module.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/app.module.ts):
  - Global `RateLimitGuard` (`APP_GUARD`) with configurable rules (`auth`, `admin_auth`, `search`, `playback_init`, `storage_migration`, `upload`, `default`), per-user/per-IP keying, single-check deduplication (`__ahRateLimitChecked`), automatic Redis -> in-memory fallback, fail-open on store error, and explicit bypass for `/api/health*` and `/ws*`.

### Operational Monitoring, Telegram Alerts & Admin Integration
- [operational-monitoring.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/admin/services/operational-monitoring.service.ts): Unified monitoring snapshot (DB, Redis mode, Local Disk, R2 Vault/HotCache, Hot Cache stats, Migration queue, FFmpeg active/stuck streams, Backup summary) and opt-in Telegram alerting (disabled by default in local dev, incident deduplication with `cooldownSec`, recovery notifications, zero hardcoded tokens).
- [admin-operations.controller.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/admin/controllers/admin-operations.controller.ts) & [admin.module.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/admin/admin.module.ts): Added RBAC-protected endpoints:
  - `GET /api/admin/ops/monitoring`
  - `GET /api/admin/ops/backups`, `POST /api/admin/ops/backups`, `POST /api/admin/ops/backups/:id/verify`
  - `GET /api/admin/ops/rate-limits`, `PUT /api/admin/ops/rate-limits`
  - `GET /api/admin/ops/alerts`, `PUT /api/admin/ops/alerts`
- [admin-ops.api.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/api/admin-ops.api.ts) & [AdminLiveOpsSection.tsx](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/components/admin/AdminLiveOpsSection.tsx): Integrated System Health, Rate Limit summary, Alerts toggle, and PostgreSQL Backups/Verify panel into Live Ops.
